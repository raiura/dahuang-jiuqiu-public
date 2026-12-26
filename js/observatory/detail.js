
async function loadCharacterRoster(){
    var sid = G('saveId');
    var gid = G('gameId');
    if(!sid){ log('warn', '请先填写存档ID'); return; }
    log('info', '加载角色群像...');
    try{
        var r = await api('GET', '/characters?saveId=' + sid + '&gameId=' + gid);
        if(r.data.success && r.data.data){
            var chars = r.data.data || [];
            renderCharacterRoster(chars);
            log('success', '角色群像: ' + chars.length + ' 人');
        }else{
            log('warn', '加载角色群像失败');
        }
    }catch(e){
        log('error', '加载角色群像异常: ' + e.message);
    }
}

function renderCharacterRoster(chars){
    var container = $('rosterViewer');
    if(!container){
        // 如果容器不存在，创建一个（可能页面还没刷新）
        log('warn', '角色群像容器未找到，请先刷新页面');
        return;
    }
    if(!chars.length){
        container.innerHTML = '<div class="empty-state">该存档下无角色</div>';
        return;
    }
    var html = '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;">';
    chars.forEach(function(c){
        var state = c._state || {};
        // Phase 4 兼容：acquiredHexagram 已结构化为 { name, symbol, changedAt, triggerBeadId }
        var rawAcquired = state.acquiredHexagram;
        var acquired = (rawAcquired && typeof rawAcquired === 'object' ? rawAcquired.name : rawAcquired) || c.acquired?.currentHexagram || '--';
        var loc = state.currentLocation || c.currentLocation || '未知';
        var locParts = loc.split('/');
        var locShort = locParts[locParts.length - 1] || loc;
        var yaoCount = (state.yaoHistory || []).length;
        html += '<div style="background:rgba(255,255,255,0.03);border-radius:10px;padding:12px;border:1px solid rgba(255,255,255,0.06);cursor:pointer;" onclick="selectCharacter(\'' + (c._id || c.characterId || '') + '\')">' +
            '<div style="font-weight:600;color:#d4a574;margin-bottom:6px;">' + (c.name || '未命名') + '</div>' +
            '<div style="font-size:11px;color:#888;line-height:1.6;">' +
                '后天: ' + acquired + '<br>' +
                '位置: @' + locShort + '<br>' +
                '变爻: ' + yaoCount + ' 次<br>' +
                '对话: ' + (state.dialogueCount || 0) + ' 轮' +
            '</div>' +
        '</div>';
    });
    html += '</div>';
    container.innerHTML = html;
}

function selectCharacter(cid){
    $('characterId').value = cid;
    // 如果当前视角是角色，自动刷新角色列表
    if($('perspective').value === 'character'){
        loadPerspectiveCharacters();
    }
    saveObservatoryConfig();
    log('info', '已切换到角色: ' + cid);
    refreshYao();
}

async function loadTimeline(){
    var sid = G('saveId');
    var gid = G('gameId');
    if(!sid){ log('warn', '请先填写存档ID'); return; }
    log('info', '加载时间轴...');
    try{
        var r = await api('GET', '/games/' + gid + '/chronicle/v2/timeline?saveId=' + sid + '&limit=50');
        if(r.data.success && r.data.data){
            var timeline = r.data.data.timeline || [];
            renderTimeline(timeline);
            log('success', '时间轴: ' + timeline.length + ' 个事件');
        }else{
            log('warn', '加载时间轴失败');
        }
    }catch(e){
        log('error', '加载时间轴异常: ' + e.message);
    }
}

function renderTimeline(timeline){
    var container = $('timelineViewer');
    if(!timeline || !timeline.length){
        container.innerHTML = '<div class="empty-state">暂无时间轴数据<br><small>推进时间或进行对话后产生事件</small></div>' +
            '<div style="margin-top:10px;"><button class="btn-sm" onclick="loadTimeline()" style="padding:6px 14px;font-size:12px;">📅 刷新</button></div>';
        return;
    }

    var OWNER_COLORS = {
        player: '#60a5fa', playerCharacter: '#60a5fa', character: '#4ade80', scene: '#f472b6',
        world: '#fbbf24', faction: '#a78bfa', object: '#fb923c'
    };
    var TYPE_NAMES = {
        dialogue: '对话', experience: '经历', star_resonance: '命星',
        consolidated: '凝缩', move: '移动', realm: '游境', celestial_change: '天象',
        state_change: '状态', subjective_sensing: '独白', unknown: '未知'
    };

    var html = '<div style="position:relative;padding-left:20px;">';
    html += '<div style="position:absolute;left:6px;top:0;bottom:0;width:2px;background:rgba(212,165,116,0.3);"></div>';

    timeline.forEach(function(item, i){
        var st = item.spacetime || {};
        var timeStr = (st.month||1) + '月' + (st.day||1) + '日' + (st.hourName ? ' ' + st.hourName : '');
        var ownerColor = OWNER_COLORS[item.ownerType] || '#888';
        var typeName = TYPE_NAMES[item.eventType] || item.eventType || '未知';
        var summary = item.summary || '无摘要';
        var beadId = (item.entryId || item._id || '?').toString().slice(-6);

        // Phase A 增强⑩：静默窗口灰标
        var isEmpty = item.metadata && item.metadata._emptyBead === true;
        var opacity = isEmpty ? '0.6' : '1.0';
        var bgClass = isEmpty ? 'timeline-empty' : '';
        var emptyIndicator = isEmpty ? '<span class="empty-indicator">🌑</span>' : '';
        var displaySummary = isEmpty ? '（静默期）' : escapeHtml(summary.substring(0, 80)) + (summary.length > 80 ? '...' : '');

        // ★SURGE-20260920-U2 徽标同步（观测台 UX 追平批·与 beads.js 同源语义）：
        //   驻留珠/世界模板珠在角色时间线视图同样有标识（普适防线）。
        var uxTags = '';
        if(item.eventType === 'state_change' && item.metadata && item.metadata.activityMeta && item.metadata.activityMeta.stayPut){
            uxTags += ' <span style="font-size:10px;color:#cbd5e1;">⏸ 驻留</span>';
        }
        if(item.saveId === '__template__'){
            uxTags += ' <span style="font-size:10px;color:#facc15;">🌐 世界模板</span>';
        }

        html += '<div style="position:relative;margin-bottom:12px;padding-left:16px;opacity:' + opacity + ';" class="' + bgClass + '">' +
            '<div style="position:absolute;left:-17px;top:6px;width:10px;height:10px;border-radius:50%;background:' + ownerColor + ';border:2px solid #1a1a2e;"></div>' +
            '<div style="font-size:10px;color:#888;margin-bottom:2px;">' + timeStr + ' · <span style="color:' + ownerColor + ';">' + (item.ownerType || '?') + '</span> · ' + typeName + uxTags + ' <span style="color:#555;">#' + beadId + '</span></div>' +
            '<div style="font-size:12px;color:#ccc;line-height:1.5;">' + emptyIndicator + displaySummary + '</div>' +
        '</div>';
    });

    html += '</div>';
    html += '<div style="margin-top:10px;"><button class="btn-sm" onclick="loadTimeline()" style="padding:6px 14px;font-size:12px;">📅 刷新</button></div>';
    container.innerHTML = html;
}

function renderAuraAnalysis(bead){
    var aura = bead.auraField || {};
    var html = '';

    // embedding
    if(aura.embedding){
        var vecLen = aura.embedding.vector ? aura.embedding.vector.length : 0;
        html += '<div class="aura-card">' +
            '<div class="aura-card-title">Embedding 向量</div>' +
            '<div class="aura-value">' + vecLen + ' 维</div>' +
            '<div class="aura-desc">' + (aura.embedding.model || '未知模型') + '</div>' +
        '</div>';
    }

    // sentiment
    if(aura.sentiment){
        html += '<div class="aura-card">' +
            '<div class="aura-card-title">情感极性</div>' +
            '<div class="aura-value">' + (aura.sentiment.polarity > 0 ? '正面' : aura.sentiment.polarity < 0 ? '负面' : '中性') + '</div>' +
            '<div class="aura-desc">强度: ' + (aura.sentiment.intensity || 0).toFixed(2) + '</div>' +
        '</div>';
    }

    // themes
    if(aura.themes && aura.themes.length){
        html += '<div class="aura-card">' +
            '<div class="aura-card-title">主题标签</div>' +
            '<div class="aura-value">' + aura.themes.slice(0, 5).join(', ') + '</div>' +
        '</div>';
    }

    // yaoField
    if(aura.yaoField){
        html += '<div class="aura-card">' +
            '<div class="aura-card-title">爻象场</div>' +
            '<div class="aura-value">' + (aura.yaoField.hexagram || '--') + '</div>' +
            '<div class="aura-desc">' + (aura.yaoField.changedYao ? '变爻: ' + aura.yaoField.changedYao.join(', ') : '无变爻') + '</div>' +
        '</div>';
    }

    // TD-P8D-3：爻象侧写（yaoProfile）——场景珠子展示场域维度名，世界珠子展示 position 语义，其余展示动爻位置
    var yp = bead.yaoProfile;
    if(yp && (yp.hexagram || (yp.yaoOffsets && yp.yaoOffsets.length))){
        var FIELD_DIM_NAMES = ['地底/根基', '地表/入口', '人境/活动', '天际/气运', '灵脉/能量', '虚空/边界'];
        var offsets = yp.yaoOffsets || [];
        var isPlaceholder = offsets.length === 6 && offsets.every(function(v){ return v === 0; });
        var offsetsDesc;
        if (bead.ownerType === 'scene' && offsets.length === 1){
            offsetsDesc = '场域维度：' + (FIELD_DIM_NAMES[offsets[0]] || ('位置' + offsets[0]));
        } else if (bead.ownerType === 'world' && offsets.length === 1){
            offsetsDesc = offsets[0] === 5 ? '天道规则变化' : '地脉动摇';
        } else if (offsets.length && !isPlaceholder){
            offsetsDesc = '动爻位置：' + offsets.join('、');
        } else {
            offsetsDesc = '无动爻';
        }
        // 爻象侧写：此处显示该珠此刻滑动卦（yp.hexagram）——此珠之象，非本命卦
        html += '<div class="aura-card">' +
            '<div class="aura-card-title">爻象侧写</div>' +
            '<div class="aura-value">' + (yp.hexagram || '--') + '</div>' +
            '<div class="aura-desc">' + offsetsDesc + '</div>' +
        '</div>';
    }

    if(!html){
        html = '<div class="empty-state">该珠子无象层数据</div>';
    }
    var aa = $('auraAnalysis');
    if(aa) aa.innerHTML = html;
}

function switchDetailTab(name){
    document.querySelectorAll('.detail-tab').forEach(function(t){ t.classList.toggle('active', t.textContent.includes(name) || t.onclick.toString().includes("'" + name + "'")); });
    document.querySelectorAll('.detail-content').forEach(function(c){ c.classList.toggle('active', c.id === 'detail-' + name); });
    // 如果是凝练溯源 Tab，自动加载链路树
    if (name === 'condensation' && selectedBead) {
        renderCondensationTree();
    }
    // 首次切换到指定 Tab 时懒加载数据（OBS-03）
    var tabLoaders = {
        'timeline': loadTimeline,
        'roster': loadCharacterRoster,
        'prompt': loadPromptPreview,
        'funnel': testFunnel,
        'resonance': renderResonancePanel,
        'coldMemory': renderColdMemoryPanel
    };
    if(tabLoaders[name]){
        window._tabLoaded = window._tabLoaded || {};
        if(!window._tabLoaded[name]){
            window._tabLoaded[name] = true;
            tabLoaders[name]();
        }
    }
}

function switchDetailTabByIndex(idx){
    document.querySelectorAll('.detail-tab').forEach(function(t, i){ t.classList.toggle('active', i === idx); });
    document.querySelectorAll('.detail-content').forEach(function(c, i){ c.classList.toggle('active', i === idx); });
    // 凝练溯源 Tab 自动加载链路树
    if(idx === 8 && selectedBead){
        renderCondensationTree();
    }
    // 象数共振 Tab 自动加载共振面板
    if(idx === 9 && selectedBead){
        renderResonancePanel();
    }
    // 首次切换到指定 Tab 时懒加载数据（OBS-03）
    var idxNames = ['json','aura','prompt','artifact','funnel','embedding','roster','timeline','condensation','resonance','coldMemory'];
    var name = idxNames[idx];
    var tabLoaders = {
        'timeline': loadTimeline,
        'roster': loadCharacterRoster,
        'prompt': loadPromptPreview,
        'funnel': testFunnel,
        'coldMemory': renderColdMemoryPanel
    };
    if(name && tabLoaders[name]){
        window._tabLoaded = window._tabLoaded || {};
        if(!window._tabLoaded[name]){
            window._tabLoaded[name] = true;
            tabLoaders[name]();
        }
    }
}

async function testFunnel(){
    var sid = G('saveId');
    var cid = G('characterId');
    var gid = G('gameId');
    var sceneId = G('sceneId');
    if(!sid || !cid){ log('warn', '请填写存档ID和角色ID'); return; }

    log('info', '测试三层漏斗...');
    try{
        var p = 'saveId=' + sid + '&characterId=' + cid;
        if(sceneId) p += '&sceneId=' + sceneId;
        var r = await api('GET', '/games/' + gid + '/chronicle/v2/experience-context?' + p);
        var d = r.data.data || {};
        var sources = d.sources || {};
        var result = {
            精确层: sources.exactCount || 0,
            象层: sources.auraCount || 0,
            象数层: sources.xiangCount || 0,
            兜底: sources.fallbackCount || 0,
            最终: sources.finalCount || 0,
            经历: (d.experiences || []).map(function(e){ return e.title || e.summary || '无标题'; })
        };
        $('funnelViewer').innerHTML = syntaxHighlightJson(result);
        log('success', '漏斗: 精确' + result.精确层 + ' 象' + result.象层 + ' 象数' + result.象数层 + ' 最终' + result.最终);
    }catch(e){
        log('error', '漏斗测试失败: ' + e.message);
    }
}

async function loadPromptPreview(){
    var sid = G('saveId');
    var gid = G('gameId');
    var cid = G('characterId');
    if(!sid) return;

    try{
        var npcName = cid; // 简化，实际应该查角色名
        var sceneName = G('sceneId') || '默认场景';
        var p = 'saveId=' + sid + '&npcName=' + encodeURIComponent(npcName) + '&sceneName=' + encodeURIComponent(sceneName) + '&totalBudget=380';
        var r = await api('GET', '/games/' + gid + '/chronicle/v2/perspective?' + p);
        var d = r.data.data || r.data;
        if(d.promptText){
            $('promptPreview').textContent = d.promptText;
        }
    }catch(e){
        // 静默失败
    }
}

function exportLogs(){
    var entries = [];
    document.querySelectorAll('#logPanel .log-entry').forEach(function(e){
        entries.push(e.textContent);
    });
    var blob = new Blob([entries.reverse().join('\n')], {type: 'text/plain'});
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'observatory-log-' + new Date().toISOString().slice(0,19).replace(/:/g,'-') + '.txt';
    a.click();
    URL.revokeObjectURL(url);
    log('success', '日志已导出');
}

async function exportDiagnosticReport(){
    function safeG(id){ var el = document.getElementById(id); return el ? el.value.trim() : null; }
    var sid = safeG('saveId');
    var cid = safeG('characterId');
    var gid = safeG('gameId');
    log('info', '正在生成诊断报告...');
    var report = {
        exportAt: new Date().toISOString(),
        observatoryVersion: 'V2.5',
        config: {
            apiBase: safeG('apiBase'),
            jwtToken: safeG('jwtToken') ? '[PRESENT]' : '[EMPTY]',
            saveId: sid,
            gameId: gid,
            characterId: cid,
            sceneId: safeG('sceneId'),
            moveTargetScene: safeG('moveTargetScene'),
            perspective: safeG('perspective'),
            perspectiveCharacterId: safeG('perspectiveCharacterId'),
            perspectiveObjectId: safeG('perspectiveObjectId'),
            perspectiveSceneId: safeG('perspectiveSceneId'),
            sceneFilter: safeG('sceneFilter'),
            eventTypeFilter: safeG('eventTypeFilter'),
            aiPreset: safeG('aiPreset'),
            aiModel: safeG('aiModel'),
            roundMode: safeG('roundMode')
        },
        apiHistory: API_HISTORY,
        logs: Array.from(document.querySelectorAll('#logPanel .log-entry')).map(e => e.textContent)
    };
    // 如有存档，追加存档快照
    if(sid){
        try{
            var saveR = await api('GET', '/user/saves/' + sid);
            report.saveSnapshot = saveR.data && saveR.data.data || saveR.data;
        }catch(e){ report.saveSnapshot = {error: e.message}; }
    }
    // 如有角色，追加角色快照
    if(cid){
        try{
            var charR = await api('GET', '/characters/' + cid + '?saveId=' + sid);
            report.characterSnapshot = charR.data && charR.data.data || charR.data;
        }catch(e){ report.characterSnapshot = {error: e.message}; }
    }
    // 追加最新珠子快照（修复：补全 /games/{gid} 前缀）
    if(sid && gid){
        try{
            var beadR = await api('GET', '/games/' + gid + '/chronicle/v2/beads?saveId=' + sid + '&limit=100');
            report.latestBeads = beadR.data && beadR.data.data || beadR.data;
        }catch(e){ report.latestBeads = {error: e.message}; }
    }
    // 追加时间线快照（修复：补全 /games/{gid} 前缀）
    if(sid && gid){
        try{
            var tlR = await api('GET', '/games/' + gid + '/chronicle/v2/timeline?saveId=' + sid + '&limit=50');
            report.timelineSnapshot = tlR.data && tlR.data.data || tlR.data;
        }catch(e){ report.timelineSnapshot = {error: e.message}; }
    }
    // 追加世界状态快照
    if(sid && gid){
        try{
            var wsR = await api('GET', '/user/saves/' + sid + '/world-state');
            report.worldStateSnapshot = wsR.data && wsR.data.data || wsR.data;
        }catch(e){ report.worldStateSnapshot = {error: e.message}; }
    }
    var blob = new Blob([JSON.stringify(report, null, 2)], {type: 'application/json'});
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'diagnostic-report-' + sid + '-' + new Date().toISOString().slice(0,19).replace(/:/g,'-') + '.json';
    a.click();
    URL.revokeObjectURL(url);
    log('success', '诊断报告已导出 JSON');
}

async function loadArtifacts(){
    var sid = G('saveId');
    var gid = G('gameId');
    if(!sid){ log('warn', '请填写存档ID以查看应物后天状态'); return; }

    log('info', '加载应物列表（存档级）...');
    try{
        var r = await api('GET', '/objects?saveId=' + sid + '&gameId=' + gid);
        if(!r.data.success){ log('error', '应物查询失败: ' + (r.data.message || '未知错误')); return; }

        var artifacts = r.data.data || [];
        window._currentArtifacts = artifacts;

        // P2 合并重构：渲染左侧应物列表
        renderArtifactMergeList(artifacts);

        log('success', '应物加载完成: ' + artifacts.length + ' 个');

        // 自动选中：优先恢复上次选中，否则选中第一个
        var selectedId = window._selectedArtifactId;
        if(artifacts.length > 0){
            var target = null;
            if(selectedId){
                for(var i = 0; i < artifacts.length; i++){
                    if(artifacts[i].objectId === selectedId){ target = artifacts[i].objectId; break; }
                }
            }
            if(!target){ target = artifacts[0].objectId; }
            selectArtifact(target);
        } else {
            var detail = $('artifactMergeDetail');
            if(detail) detail.innerHTML = '<div class="empty-state" style="padding:40px 20px;">该存档下无应物</div>';
        }
    }catch(e){
        log('error', '加载应物失败: ' + e.message);
    }
}

/**
 * P2 合并重构：渲染左侧应物列表
 */
function renderArtifactMergeList(artifacts){
    var container = $('artifactMergeList');
    var countEl = $('artifactMergeCount');
    if(!container) return;

    if(!artifacts || artifacts.length === 0){
        container.innerHTML = '<div class="empty-state" style="padding:20px 10px;">该存档下无应物</div>';
        if(countEl) countEl.textContent = '0 个应物';
        return;
    }

    var stateNames = ['源','缘','用','转','名','归'];
    var stateColors = {
        1: '#D4A574', 2: '#4ECDC4', 3: '#E94560',
        4: '#3498DB', 5: '#8B6F47', 6: '#666666'
    };

    var html = '';
    for(var i = 0; i < artifacts.length; i++){
        var a = artifacts[i];
        var inst = a._instance || {};
        var stateIdx = (inst.sixStates?.current || 1) - 1;
        var stateLabel = stateNames[stateIdx] || '源';
        var stateColor = stateColors[stateIdx + 1] || '#666';
        var ownerName = a._ownership?.ownerName || a._instance?.ownership?.ownerName || a._ownership?.ownerId || a._instance?.ownership?.ownerId || a.initialOwnerId || '未归属';
        var progress = Math.min(1, Math.max(0, (inst.sixStates?.progress || stateIdx / 5)));

        html += '<div class="artifact-merge-card" data-object-id="' + (a.objectId || '') + '" onclick="selectArtifact(\'' + (a.objectId || '') + '\')">' +
            '<div class="artifact-merge-card-header">' +
                '<span class="artifact-merge-dot" style="background:' + stateColor + ';"></span>' +
                '<span class="artifact-merge-name">' + escapeHtml(a.name || '未命名') + '</span>' +
                '<span class="artifact-merge-state" style="color:' + stateColor + ';">' + stateLabel + '</span>' +
            '</div>' +
            '<div class="artifact-merge-meta">' +
                '<span>' + escapeHtml(ownerName) + '</span>' +
                '<span>' + (inst.reflectionCount || 0) + ' 照</span>' +
            '</div>' +
            '<div class="artifact-merge-progress"><div class="artifact-merge-progress-fill" style="width:' + Math.round(progress * 100) + '%;background:' + stateColor + ';"></div></div>' +
        '</div>';
    }

    container.innerHTML = html;
    if(countEl) countEl.textContent = artifacts.length + ' 个应物';

    // 搜索过滤：如果搜索框有值，立即应用
    filterArtifactMergeList();
}

/**
 * P2 合并重构：搜索过滤左侧应物列表
 */
function filterArtifactMergeList(){
    var input = $('artifactMergeSearch');
    var keyword = input ? (input.value || '').trim().toLowerCase() : '';
    var cards = document.querySelectorAll('.artifact-merge-card');
    var visible = 0;

    cards.forEach(function(card){
        var text = card.textContent.toLowerCase();
        var show = !keyword || text.includes(keyword);
        card.style.display = show ? '' : 'none';
        if(show) visible++;
    });

    var countEl = $('artifactMergeCount');
    if(countEl){
        var total = window._currentArtifacts ? window._currentArtifacts.length : cards.length;
        if(keyword){
            countEl.textContent = '显示 ' + visible + ' / ' + total + ' 个应物';
        } else {
            countEl.textContent = total + ' 个应物';
        }
    }
}

/**
 * OBJ-RECALL v1.0：选中应物，加载六维上下文
 * @param {String} objectId - 应物 objectId
 */
function selectArtifact(objectId){
    if(!objectId){ log('warn', '应物ID缺失'); return; }

    // 1. 高亮选中的应物（兼容旧列表 + 新合并列表）
    document.querySelectorAll('.artifact-item, .artifact-status-item, .artifact-merge-card').forEach(function(el){
        el.classList.remove('selected');
        el.style.background = '';
        el.style.border = '';
    });
    var cards = document.querySelectorAll('.artifact-merge-card');
    for(var i = 0; i < cards.length; i++){
        if(cards[i].dataset.objectId === objectId){
            cards[i].classList.add('selected');
            cards[i].style.background = 'rgba(212,165,116,0.1)';
            cards[i].style.border = '1px solid rgba(212,165,116,0.25)';
            break;
        }
    }
    // 兼容旧列表
    var items = document.querySelectorAll('.artifact-item, .artifact-status-item');
    for(var k = 0; k < items.length; k++){
        if(items[k].getAttribute('onclick') && items[k].getAttribute('onclick').includes("'" + objectId + "'")){
            items[k].style.background = 'rgba(212,165,116,0.08)';
            items[k].style.border = '1px solid rgba(212,165,116,0.2)';
            break;
        }
    }

    // 2. 获取应物信息
    var artifacts = window._currentArtifacts || [];
    var art = null;
    for(var j = 0; j < artifacts.length; j++){
        if(artifacts[j].objectId === objectId){ art = artifacts[j]; break; }
    }
    if(!art){ log('warn', '未找到应物: ' + objectId); return; }

    window._selectedArtifactId = objectId;

    // 3. P2 合并重构：渲染右侧详情区
    renderArtifactMergeDetail(art);

    // 4. 渲染六爻（先天 only）
    if(typeof renderObjectHexagram === 'function'){
        renderObjectHexagram('objectHexagramViewer', art);
    }

    // 5. 加载六维上下文（异步）
    if(typeof loadObjectContext === 'function'){
        loadObjectContext(objectId);
    }

    // 5b. ★件⑥：加载来历珠（layer≥5·只读折叠段·异步）
    if(typeof loadObjectOrigin === 'function'){
        loadObjectOrigin(objectId);
    }

    // 6. 同步设置 perspectiveObjectId 并刷新珠串
    var pObjSel = $('perspectiveObjectId');
    if(pObjSel){
        pObjSel.value = objectId;
    }
    if(typeof refreshBeads === 'function'){
        refreshBeads();
    }

    log('info', '已选中应物: ' + (art.name || objectId));
}

/**
 * P2 合并重构：渲染右侧应物详情区
 */
function renderArtifactMergeDetail(art){
    var container = $('artifactMergeDetail');
    if(!container) return;

    var inst = art._instance || {};
    var stateNames = ['源','缘','用','转','名','归'];
    var stateIdx = (inst.sixStates?.current || 1) - 1;
    var stateName = stateNames[stateIdx] || '源';
    var hexName = art.congenital?.hexagram?.name || '--';
    var hexSymbol = art.congenital?.hexagram?.symbol || (typeof guaSymbols === 'object' ? guaSymbols[hexName] : '') || '';
    var element = art.congenital?.element || '--';
    var ownerName = art._ownership?.ownerName || inst.ownership?.ownerName || art._ownership?.ownerId || inst.ownership?.ownerId || art.initialOwnerId || '未归属';
    var locationName = inst.currentSceneId || inst.currentLocation || '未知位置';

    var html = '<div class="artifact-detail-header">' +
        '<div class="artifact-detail-name">' + escapeHtml(art.name || '未命名') + ' ' + hexSymbol + ' ' + escapeHtml(hexName) + '</div>' +
        '<div class="artifact-detail-sub">' + escapeHtml(element) + ' · ' + stateName + ' · ' + (inst.reflectionCount || 0) + '照 · ' + escapeHtml(ownerName) + ' · ' + escapeHtml(locationName) + '</div>' +
    '</div>';

    // 分段：先天定象（展开）
    html += renderArtifactDetailSection('☯ 先天定象', 'objectHexagramViewer', true);
    // 分段：六态推进（展开）
    html += renderArtifactDetailSection('⚡ 六态推进', 'objectStateTransitionsViewer', true);
    // 分段：此物经历（折叠）
    html += renderArtifactDetailSection('📜 此物经历', 'objectTimelineViewer', false);
    // 分段：归属变迁（折叠）
    html += renderArtifactDetailSection('🔃 归属变迁', 'objectOwnershipViewer', false);
    // 分段：六态流转历史（折叠）
    html += renderArtifactDetailSection('🔥 六态流转历史', 'objectStateHistoryViewer', false);
    // 分段：来历（★TD-20261108-YINGWU-Y4a 件⑥·只读·默认折叠 ⇒ 默认截图不变·视觉基线不重拍）
    html += renderArtifactDetailSection('📜 来历（L5+）', 'objectOriginViewer', false);

    container.innerHTML = html;

    // 如果六态数据已在应物对象中，立即渲染六态流转历史
    renderArtifactStateHistory(inst.sixStates, 'objectStateHistoryViewer');
}

function renderArtifactDetailSection(title, containerId, open){
    return '<div class="artifact-detail-section ' + (open ? 'open' : '') + '">' +
        '<div class="artifact-section-header" onclick="toggleArtifactSection(this)">' +
            '<span>' + title + '</span>' +
            '<span class="artifact-section-toggle">' + (open ? '▼' : '▶') + '</span>' +
        '</div>' +
        '<div class="artifact-section-body">' +
            '<div id="' + containerId + '"></div>' +
        '</div>' +
    '</div>';
}

/**
 * ★TD-20261108-YINGWU-Y4a 件⑥：应物「来历」只读折叠段（layer≥5 珠 · summary + 层位）
 *
 * 病（侦察 §8.3 / A6）：应物**来历珠**（L5~L8·模板层 152 颗）今天**没有任何观测面**渲染 —
 *   件② 把它们接进 prompt 之后，实测仍然"手不可见"（改了没有眼睛看）。
 * 数据：复用**既有** qianlong 读口 `GET /api/characters/:id/qianlong?ownerType=object&saveId=&gameId=`
 *   （ownerType=object 由 Y-2 打通；返回 groups.frameworkHigh/eraFramework/yearFramework）。
 *   ★只取 layer≥5（令 §六）⇒ frameworkHigh(cycle/epoch/origin) + eraFramework(era)；
 *     年级框架(L4) 不进来历段（L1~L4 属六维口径，见 §五段「此物经历」）。
 * 只读纪律：不写库、无编辑入口、无内联业务事件（折叠用既有 `toggleArtifactSection`）；
 *   **默认折叠** ⇒ 默认截图不变 ⇒ 视觉基线不重拍（令 §六）。无珠 ⇒ 「暂无来历珠」（不编）。
 */
async function loadObjectOrigin(objectId){
    var container = document.getElementById('objectOriginViewer');
    if(!container) return;
    container.innerHTML = '<div class="empty-state" style="padding:10px;">加载来历…</div>';

    var sid = G('saveId');
    var gid = G('gameId');
    if(!sid){
        container.innerHTML = '<div class="empty-state" style="padding:10px;">请填写存档ID以查看应物来历</div>';
        return;
    }
    try{
        var q = '/characters/' + encodeURIComponent(objectId) + '/qianlong?ownerType=object&saveId=' + encodeURIComponent(sid);
        if(gid) q += '&gameId=' + encodeURIComponent(gid);
        var r = await api('GET', q);
        if(!r.data.success){
            container.innerHTML = '<div class="empty-state" style="padding:10px;">来历查询失败：' + escapeHtml(r.data.message || '未知错误') + '</div>';
            return;
        }
        var groups = (r.data.data && r.data.data.groups) || {};
        var beads = (groups.frameworkHigh || []).concat(groups.eraFramework || [])
            .filter(function(b){ return b && Number(b.layer) >= 5; });
        // 层位新→旧（L8 元 → L5 世）；同层保持服务端序（layer desc + spacetime asc）
        beads.sort(function(a, b){ return (Number(b.layer) || 0) - (Number(a.layer) || 0); });

        if(beads.length === 0){
            container.innerHTML = '<div class="empty-state" style="padding:10px;">暂无来历珠</div>';
            return;
        }

        var html = '<div style="font-size:11px;color:#888;margin-bottom:6px;">共 ' + beads.length + ' 颗（layer≥5 · 只读）</div>';
        html += '<div style="max-height:320px;overflow:auto;">';
        for(var i = 0; i < beads.length; i++){
            var b = beads[i];
            var summary = b.summary || b.flesh || '';
            html += '<div style="padding:4px 0;border-bottom:1px solid rgba(255,255,255,0.05);">' +
                '<span style="font-size:10px;color:#d4a574;margin-right:6px;">L' + escapeHtml(String(b.layer || '-')) + '</span>' +
                (b.ageTag ? '<span style="font-size:10px;color:#888;margin-right:6px;">' + escapeHtml(b.ageTag) + '</span>' : '') +
                '<span style="font-size:12px;color:#ccc;">' + escapeHtml(String(summary)) + '</span>' +
            '</div>';
        }
        html += '</div>';
        container.innerHTML = html;
    }catch(e){
        container.innerHTML = '<div class="empty-state" style="padding:10px;">来历加载失败：' + escapeHtml(e.message || '') + '</div>';
    }
}

function toggleArtifactSection(header){
    var section = header.parentElement;
    section.classList.toggle('open');
    var toggle = header.querySelector('.artifact-section-toggle');
    if(toggle) toggle.textContent = section.classList.contains('open') ? '▼' : '▶';
}

/**
 * P2 合并重构：渲染单个应物的六态流转历史
 */
function renderArtifactStateHistory(sixStates, containerId){
    var container = document.getElementById(containerId);
    if(!container) return;

    // ★Y-4b-1a #22（2026-11-09）：模型只有 `history`（模板 object.js / 档级 userSave.js），
    //   `timeline` 是旧字段 ⇒ 旧读法恒空（「六态流转历史」面板永远「暂无态变记录」）。
    //   本修只读兼容：优先 timeline（旧数据），否则由 history 派生（from=前一 state / to=state）。
    var timeline = sixStates?.timeline || null;
    if (!Array.isArray(timeline) || timeline.length === 0) {
        var hist = Array.isArray(sixStates?.history) ? sixStates.history : [];
        timeline = hist.map(function(ev, i) {
            var prev = i > 0 ? hist[i - 1].state : ev.state;
            return { from: prev, to: ev.state, at: ev.timestamp, reason: ev.reason, reflectionId: ev.reflectionId };
        });
    }
    if(timeline.length === 0){
        container.innerHTML = '<div class="empty-state" style="padding:10px;">暂无态变记录</div>';
        return;
    }

    var stateNames = {1:'源',2:'缘',3:'用',4:'转',5:'名',6:'归'};
    var html = '<div style="position:relative;padding-left:20px;">';
    html += '<div style="position:absolute;left:6px;top:0;bottom:0;width:2px;background:rgba(212,165,116,0.3);"></div>';

    timeline.slice().reverse().forEach(function(ev){
        var timeStr = ev.timestamp ? new Date(ev.timestamp).toLocaleString('zh-CN') : (ev.at || '');
        var fromName = stateNames[ev.from] || '源';
        var toName = stateNames[ev.to] || '源';
        html += '<div style="position:relative;margin-bottom:10px;padding-left:14px;">' +
            '<div style="position:absolute;left:-17px;top:6px;width:10px;height:10px;border-radius:50%;background:#d4a574;border:2px solid #1a1a2e;"></div>' +
            '<div style="font-size:10px;color:#888;margin-bottom:2px;">' + timeStr + '</div>' +
            '<div style="font-size:12px;color:#ccc;">' +
                '<span style="color:#aaa;">' + fromName + '</span> → <span style="color:#d4a574;">' + toName + '</span>' +
                (ev.reason ? ' <span style="color:#555;">(' + escapeHtml(ev.reason) + ')</span>' : '') +
            '</div>' +
        '</div>';
    });

    html += '</div>';
    container.innerHTML = html;
}

async function renderResonancePanel() {
    var viewer = $('resonanceViewer');
    if (!selectedBead) {
        viewer.innerHTML = '<div class="empty-state">请先选择一颗珠子</div>';
        return;
    }

    if (!selectedBead.yaoProfile?.hexagram) {
        viewer.innerHTML = '<div class="empty-state">该珠子无卦象信息，无法展示象数共振</div>';
        return;
    }

    viewer.innerHTML = '<div class="condensation-loading">正在召唤历史呼应...</div>';

    try {
        var gameId = $('gameId').value;
        var saveId = G('saveId');
        var beadId = selectedBead._id || selectedBead.entryId;
        var url = G('apiBase') + '/games/' + gameId + '/chronicle/v2/resonance' +
            '?saveId=' + encodeURIComponent(saveId) +
            '&beadId=' + encodeURIComponent(beadId) +
            '&limit=5';

        var res = await fetch(url, { headers: { 'Authorization': 'Bearer ' + G('jwtToken') } });
        var data = await res.json();

        if (!data.success || !data.data) {
            viewer.innerHTML = '<div class="empty-state">加载失败: ' + (data.message || '未知错误') + '</div>';
            return;
        }

        var result = data.data;
        var beads = result.beads || [];
        var scores = result.resonanceScores || [];
        var scoreMap = {};
        for (var i = 0; i < scores.length; i++) {
            var s = scores[i];
            scoreMap[s.beadId] = s.totalScore;
        }

        if (beads.length === 0) {
            viewer.innerHTML = '<div class="empty-state">未找到与「' + selectedBead.yaoProfile.hexagram + '」呼应的历史珠子</div>';
            return;
        }

        var html = '<div class="resonance-panel">';
        // 此珠卦象=该珠此刻滑动卦（非本命卦）
        html += '<div class="resonance-header">' +
            '<span class="resonance-title">🔔 象数共振</span>' +
            '<span class="resonance-subtitle">当前珠子卦象：' + (selectedBead.yaoProfile.hexagram || '--') + '</span>';
        if (result.queryMeta) {
            html += '<span class="resonance-meta">扫描 ' + (result.queryMeta.totalScanned || 0) + ' 颗 · 主层 ' + (result.queryMeta.dominantLayer || '--') + '</span>';
        }
        html += '</div>';
        html += '<div class="resonance-list">';

        for (var i = 0; i < beads.length; i++) {
            var b = beads[i];
            var idStr = (b._id || b.entryId || '').toString();
            var score = scoreMap[idStr] || 0;
            var timeStr = formatSpacetimeShort(b.spacetime);
            var hexagram = b.yaoProfile?.hexagram || '--';
            var summary = b.summary || '（无摘要）';
            var layerType = b.layerType || 'hour';

            // 此珠卦象=该珠此刻滑动卦（此珠之象，非本命卦）
            html += '<div class="resonance-card" onclick="selectBead(\'' + idStr + '\')">' +
                '<div class="resonance-card-header">' +
                '<span class="resonance-card-time">' + timeStr + '</span>' +
                '<span class="resonance-card-hexagram">☯ ' + hexagram + '</span>' +
                '<span class="resonance-card-score">共鸣度 ' + Math.round(score * 100) + '%</span>' +
                '</div>' +
                '<div class="resonance-card-body">' +
                '<div class="resonance-card-summary">' + escapeHtml(summary) + '</div>' +
                '<div class="resonance-card-layer">层级：' + (layerType || '未知') + '</div>' +
                '</div>' +
                '</div>';
        }

        html += '</div></div>';
        viewer.innerHTML = html;
    } catch (e) {
        viewer.innerHTML = '<div class="empty-state">加载象数共振失败: ' + e.message + '</div>';
        console.error('[ResonancePanel] 加载失败:', e);
    }
}

/**
 * TD-P7C-3：剧本师模式 debug 面板
 * 场景对话走剧本师路径时（inner.scriptwriterMode=true），在 Prompt 预览上方展示：
 * 在场角色 / 错卦对 / 冷层场景记忆注入状态
 * 注：字段名为 scriptwriterMode（TD-P2 更名后实现），施工令伪码中的 directorMode 为旧名
 * @param {Object} inner - /api/dialogue 响应的 data 层（generateResponse 返回对象）
 */
function renderScriptwriterPanel(inner){
    var panel = $('scriptwriterPanel');
    if(!panel) return;
    if(!inner || !inner.scriptwriterMode){
        panel.style.display = 'none';
        panel.innerHTML = '';
        return;
    }
    var perceptions = inner.characterPerceptions || [];
    var cr = inner.crossResonance || [];
    var prompt = (inner.debug && inner.debug.prompt) || '';
    var hasColdMemory = prompt.indexOf('【冷层场景记忆】') >= 0;

    var html = '<div style="border:1px solid rgba(251,191,36,0.35);border-radius:8px;padding:12px 14px;margin-bottom:10px;background:rgba(251,191,36,0.06);">';
    html += '<div style="font-size:14px;color:#fbbf24;margin-bottom:6px;">🎬 剧本师模式</div>';
    html += '<div style="font-size:12px;color:#aaa;line-height:1.8;">';
    html += '<div>在场角色：' + (perceptions.length ? perceptions.map(function(p){ return escapeHtml(p.characterName || ''); }).join(' / ') : '无') + '</div>';
    html += '<div>错卦对：' + (cr.length ? cr.map(function(c){
        return escapeHtml(c.charA || '') + '(' + escapeHtml(c.hexA || '') + ') ↔ ' + escapeHtml(c.charB || '') + '(' + escapeHtml(c.hexB || '') + ')';
    }).join('，') : '无') + '</div>';
    html += '<div>冷层场景记忆：' + (hasColdMemory ? '❄ 已注入' : '无') + '</div>';
    html += '</div></div>';
    panel.innerHTML = html;
    panel.style.display = '';
}

/**
 * TD-P7B-1：冷层记忆面板
 * 选中凝练珠子后，调用 /v2/drill-down?batch=true 下钻召回源辰珠 rawText，
 * 按时辰排序渲染冷层记忆卡片（含冷热状态标记）。
 * DEBT-20：首帧 rawText 样本输出到 console，供写珠侧叙事密度评估留证。
 */
async function renderColdMemoryPanel() {
    var viewer = $('coldMemoryViewer');
    if (!viewer) return;
    if (!selectedBead) {
        viewer.innerHTML = '<div class="empty-state">请先选择一颗凝练珠子</div>';
        return;
    }

    // 仅凝练珠子（含 condensedFrom）可下钻
    if (!selectedBead.condensedFrom || !selectedBead.condensedFrom.length) {
        viewer.innerHTML = '<div class="empty-state">此珠非凝练珠子，无源辰珠可下钻</div>';
        return;
    }

    viewer.innerHTML = '<div class="condensation-loading">正在下钻冷层记忆...</div>';

    try {
        var url = G('apiBase') + '/games/' + G('gameId') + '/chronicle/v2/drill-down' +
            '?saveId=' + encodeURIComponent(getCurrentSaveId()) +
            '&beadId=' + encodeURIComponent(selectedBead._id || selectedBead.entryId) +
            '&batch=true';
        var res = await fetch(url, { headers: { 'Authorization': 'Bearer ' + G('jwtToken') } });
        var data = await res.json();

        if (!data.success || !data.data || !data.data.sourceBeads || !data.data.sourceBeads.length) {
            viewer.innerHTML = '<div class="empty-state">无冷层记忆数据</div>';
            return;
        }

        var sourceBeads = data.data.sourceBeads;
        var html = '<div class="cold-memory-list">';
        for (var i = 0; i < sourceBeads.length; i++) {
            var bead = sourceBeads[i];
            var timeStr = formatSpacetimeShort(bead.spacetime);
            var rawText = (bead.rawText || '').substring(0, 200);
            var statusTag = bead.layerStatus === 'cold' ? '❄' : (bead.layerStatus === 'active' ? '💠' : '🔥');
            html += '<div class="cold-memory-card" style="border:1px solid rgba(125,211,252,0.25);border-radius:8px;padding:10px 12px;margin-bottom:8px;background:rgba(125,211,252,0.05);">' +
                '<div class="cm-time" style="font-size:12px;color:#7dd3fc;margin-bottom:6px;">' + statusTag + ' ' + escapeHtml(timeStr) + '</div>' +
                '<div class="cm-text" style="font-size:13px;line-height:1.6;color:#ddd;white-space:pre-wrap;">' + escapeHtml(rawText) + '</div>' +
                '</div>';
        }
        html += '</div>';
        html += '<div style="font-size:11px;color:#888;margin-top:6px;">共 ' + sourceBeads.length + ' 帧原始记忆（按时辰排序，🔥 热层 / ❄ 冷层）</div>';
        viewer.innerHTML = html;

        // DEBT-20 评估日志：rawText 样本留证
        console.log('[DEBT-20] rawText样本:', (sourceBeads[0].rawText || '').substring(0, 100));
    } catch (e) {
        viewer.innerHTML = '<div class="empty-state">加载失败: ' + e.message + '</div>';
        console.error('[ColdMemory] 加载失败:', e);
    }
}

/**
 * TD-P7A-4：独白详情面板
 * 选中独白珠子（eventType='subjective_sensing'）时，在 JSON 详情前展示：
 * 独白头部（角色+时间）+ 卦象/共振主导 + reasoning 全文 + 冷层记忆帧数
 * @param {Object} bead
 * @returns {String} HTML（非独白珠子返回空串）
 */
function renderSubjectivePanel(bead){
    if(!bead || bead.eventType !== 'subjective_sensing') return '';
    var sub = bead.subjective || {};
    // 角色名：优先从视角缓存解析，兜底 ownerId
    var charName = '';
    if(typeof _perspectiveCache !== 'undefined' && _perspectiveCache.characters){
        var c = _perspectiveCache.characters.find(function(x){ return String(x._id || x.id) === String(bead.ownerId); });
        charName = c ? (c.name || '') : '';
    }
    if(!charName) charName = bead.ownerId || '';
    var timeStr = (typeof formatSpacetimeShort === 'function') ? formatSpacetimeShort(bead.spacetime) : '';
    var hexagram = bead.yaoProfile && bead.yaoProfile.hexagram ? bead.yaoProfile.hexagram : '';
    var resonance = sub.resonance || {};
    var drillCount = (sub.drillMemories || []).length;
    // TD-OBS-P0-3（契约暗卫修订）：reasoning 全文优先（巡检价值），subjectiveVersions[ownerId].viewpoint fallback——
    // 新独白珠双字段并存（reasoning 全文 + viewpoint=前 500 字摘要，M1 截断登记 chronicle-v2.js:592），
    // 观测台是巡检工具，全文优先、摘要兜底，避免巡检时只见 500 字摘要丢全文。
    var reasoning = sub.reasoning || '';
    if(!reasoning && bead.subjectiveVersions && bead.ownerId){
        var vpEntry = bead.subjectiveVersions[bead.ownerId];
        reasoning = (vpEntry && vpEntry.viewpoint) || '';
    }

    var html = '<div class="subjective-panel" style="border:1px solid rgba(192,132,252,0.35);border-radius:8px;padding:12px 14px;margin-bottom:12px;background:rgba(192,132,252,0.06);">';
    html += '<div style="font-size:15px;color:#c084fc;margin-bottom:4px;">🌙 角色独白 · ' + escapeHtml(charName) + '</div>';
    if(timeStr) html += '<div style="font-size:12px;color:#888;margin-bottom:8px;">' + escapeHtml(timeStr) + '</div>';
    var metaLine = [];
    // 此珠卦象=该珠此刻滑动卦（此珠之象，非本命卦）
    if(hexagram) metaLine.push('卦象：' + escapeHtml(hexagram));
    if(resonance.dominantLayer) metaLine.push('共振主导：' + escapeHtml(resonance.dominantLayer) + ' · ' + (resonance.beadsCount || 0) + '帧');
    if(metaLine.length) html += '<div style="font-size:12px;color:#aaa;margin-bottom:8px;">' + metaLine.join('　') + '</div>';
    html += '<div style="font-size:13px;line-height:1.7;color:#ddd;white-space:pre-wrap;">她刚才在想：\n“' + escapeHtml(reasoning) + '”</div>';
    if(drillCount > 0){
        html += '<div style="font-size:12px;color:#7dd3fc;margin-top:8px;">❄ 冷层记忆 ' + drillCount + ' 帧（触发：' + escapeHtml((sub.drillTrigger || {}).reason || '-') + '）</div>';
    }
    html += '</div>';
    return html;
}

async function renderCondensationTree() {
    var viewer = $('condensationTreeViewer');
    if (!selectedBead) {
        viewer.innerHTML = '<div class="empty-state">请先选择一颗珠子</div>';
        return;
    }

    // 非凝练珠子且无任何链路关系的提示
    if (!selectedBead.condensedFrom?.length && !selectedBead.condensedTo) {
        viewer.innerHTML = '<div class="condensation-no-chain">' +
            '<div>此珠为辰级原始记录，尚未被凝练</div>' +
            (selectedBead.condensedTo ? 
                '<div class="hint">已凝练至 #' + String(selectedBead.condensedTo).slice(-6) + '</div>' :
                '<div class="hint">无凝练链路信息</div>') +
            '</div>';
        return;
    }

    viewer.innerHTML = '<div class="condensation-loading">正在加载凝练链路...</div>';

    try {
        var gameId = $('gameId').value;
        var url = G('apiBase') + '/games/' + gameId + '/chronicle/v2/condensation-chain' +
            '?entryId=' + encodeURIComponent(selectedBead.entryId) +
            '&direction=both&depth=3&includeData=false';

        var res = await fetch(url, { headers: { 'Authorization': 'Bearer ' + G('jwtToken') } });
        var data = await res.json();

        if (!data.success || !data.data) {
            viewer.innerHTML = '<div class="empty-state">加载失败: ' + (data.message || '未知错误') + '</div>';
            return;
        }

        var chain = data.data;
        var html = '<div class="condensation-tree">';

        // 根节点
        html += renderCondensationNode(chain.chainRoot, 0, true);

        // 向上溯源（下级来源）
        if (chain.ancestors && chain.ancestors.length > 0) {
            html += '<div class="condensation-children">';
            html += '<div style="font-size:11px;color:#888;margin:8px 0;">▼ 由以下珠子凝练而来</div>';
            for (var i = 0; i < chain.ancestors.length; i++) {
                html += renderCondensationNodeRecursive(chain.ancestors[i], 1);
            }
            html += '</div>';
        }

        // 向下追向（上级去向）
        if (chain.descendants && chain.descendants.length > 0) {
            html += '<div style="font-size:11px;color:#888;margin:12px 0 8px;">▲ 凝练去向</div>';
            for (var i = 0; i < chain.descendants.length; i++) {
                html += renderCondensationNodeRecursive(chain.descendants[i], 1);
            }
        }

        // 统计栏
        if (chain.stats) {
            html += '<div class="condensation-stats">' +
                '<span>📊 总节点: ' + (chain.stats.totalNodes || 0) + '</span>' +
                '<span>📏 最大深度: ' + (chain.stats.maxDepth || 0) + '</span>' +
                '<span>📋 层级: ' + formatLayerDistribution(chain.stats.layerDistribution) + '</span>' +
                '</div>';
        }

        html += '</div>';
        viewer.innerHTML = html;
    } catch (e) {
        viewer.innerHTML = '<div class="empty-state">加载凝练链路失败: ' + e.message + '</div>';
        console.error('[CondensationTree] 加载失败:', e);
    }
}

function renderCondensationNode(node, depth, isRoot) {
    var layerClass = 'layer-' + (node.layerType || 'hour');
    // 此珠卦象=该珠此刻滑动卦（此珠之象，非本命卦）
    var hexagramTag = node.yaoProfile?.hexagram ?
        '<span class="condensation-node-hexagram">☯ ' + node.yaoProfile.hexagram + '</span>' : '';
    var timeStr = formatSpacetimeShort(node.spacetime);
    // TD-P7B-2：冷热层三态标记（❄ 冷层归档 / 💠 凝练产物 / 🔥 热层）
    var coldHotTag = '<span class="condensation-node-layerstatus" title="' +
        (node.layerStatus === 'cold' ? '冷层（已凝练归档）' : (node.layerStatus === 'active' ? '凝练产物（聚合态）' : '热层')) + '">' +
        (node.layerStatus === 'cold' ? '❄' : (node.layerStatus === 'active' ? '💠' : '🔥')) + '</span>';

    return '<div class="condensation-node ' + layerClass + (isRoot ? ' root-node' : '') + '" ' +
        'data-entry-id="' + node.entryId + '" ' +
        'onclick="onCondensationNodeClick(this, \'' + node.entryId + '\')">' +
        '<div class="condensation-node-header">' +
        '<span class="condensation-node-layer">' + (node.layerName || node.layerType) + '</span>' +
        coldHotTag +
        hexagramTag +
        '<span class="condensation-node-summary" title="' + (node.summary || '') + '">' +
            (node.summary || '(无摘要)') + '</span>' +
        '<span class="condensation-node-time">' + timeStr + '</span>' +
        '</div>' +
        '</div>';
}

function renderCondensationNodeRecursive(node, depth) {
    var layerClass = 'layer-' + (node.layerType || 'hour');
    var isLeaf = !node.hasChildren;
    // 此珠卦象=该珠此刻滑动卦（此珠之象，非本命卦）
    var hexagramTag = node.yaoProfile?.hexagram ?
        '<span class="condensation-node-hexagram">☯ ' + node.yaoProfile.hexagram + '</span>' : '';
    var timeStr = formatSpacetimeShort(node.spacetime);
    // TD-P7B-2：冷热层三态标记（❄ 冷层归档 / 💠 凝练产物 / 🔥 热层）
    var coldHotTag = '<span class="condensation-node-layerstatus" title="' +
        (node.layerStatus === 'cold' ? '冷层（已凝练归档）' : (node.layerStatus === 'active' ? '凝练产物（聚合态）' : '热层')) + '">' +
        (node.layerStatus === 'cold' ? '❄' : (node.layerStatus === 'active' ? '💠' : '🔥')) + '</span>';

    var toggle = node.hasChildren ?
        '<span class="condensation-toggle" onclick="event.stopPropagation();toggleCondensationBranch(this)">▼</span>' :
        '<span style="display:inline-block;width:16px;"></span>';

    var viewBtn = isLeaf ?
        '<span class="condensation-view-btn" onclick="event.stopPropagation();viewBeadById(\'' + node.entryId + '\')">👁 查看</span>' : '';

    var html = '<div class="condensation-node ' + layerClass + (isLeaf ? ' leaf-node' : ' has-children') + '" ' +
        'data-entry-id="' + node.entryId + '" ' +
        'data-has-children="' + (node.hasChildren ? '1' : '0') + '" ' +
        'onclick="onCondensationNodeClick(this, \'' + node.entryId + '\')">' +
        '<div class="condensation-node-header">' +
        toggle +
        '<span class="condensation-node-layer">' + (node.layerName || node.layerType) + '</span>' +
        coldHotTag +
        hexagramTag +
        '<span class="condensation-node-summary" title="' + (node.summary || '') + '">' +
            (node.summary || '(无摘要)') + '</span>' +
        '<span class="condensation-node-time">' + timeStr + '</span>' +
        viewBtn +
        '</div>' +
        '</div>';

    // 递归子节点
    if (node.children && node.children.length > 0) {
        html += '<div class="condensation-children">';
        for (var i = 0; i < node.children.length; i++) {
            html += renderCondensationNodeRecursive(node.children[i], depth + 1);
        }
        html += '</div>';
    }

    return html;
}

function onCondensationNodeClick(el, entryId) {
    if (condensationClickTimer) {
        clearTimeout(condensationClickTimer);
        condensationClickTimer = null;
        // 双击：在主列表定位并选中该珠子
        locateAndSelectBead(entryId);
    } else {
        condensationClickTimer = setTimeout(function() {
            condensationClickTimer = null;
            // 单击：展开/折叠（如果是 has-children）
            if (el.getAttribute('data-has-children') === '1') {
                toggleCondensationBranch(el.querySelector('.condensation-toggle'));
            }
        }, 250);
    }
}

function toggleCondensationBranch(toggleEl) {
    var node = toggleEl.closest('.condensation-node');
    var children = node.nextElementSibling;
    if (!children || !children.classList.contains('condensation-children')) return;
    
    if (children.style.display === 'none') {
        children.style.display = '';
        toggleEl.textContent = '▼';
    } else {
        children.style.display = 'none';
        toggleEl.textContent = '▶';
    }
}

function locateAndSelectBead(entryId) {
    // 先查找珠子是否在已加载列表中
    var bead = allBeads.find(function(b) { return b.entryId === entryId; });
    if (bead) {
        selectBead(entryId);
        // 滚动到视口
        var card = document.querySelector('.bead-card[data-entry-id="' + entryId + '"]');
        if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
        // 不在当前列表，提示用户
        alert('该珠子不在当前加载的珠串列表中。请在配置栏调整过滤条件后重试。');
    }
}

async function viewBeadById(entryId) {
    try {
        var gameId = $('gameId').value;
        var url = G('apiBase') + '/games/' + gameId + '/chronicle/v2/beads?entryId=' + encodeURIComponent(entryId);
        // 注：/v2/beads 接口当前不支持 entryId 精确查询，需用 saveId + limit 配合
        // 如果 beads API 不支持单条查询，改用直接查数据库或新增接口
        // 暂时方案：在主列表中查找，如果找不到则显示提示
        locateAndSelectBead(entryId);
    } catch (e) {
        console.error('[viewBeadById] 失败:', e);
    }
}

function formatSpacetimeShort(st) {
    if (!st) return '';
    var parts = [];
    if (st.year != null) parts.push('Y' + st.year);
    if (st.month != null) parts.push('M' + st.month);
    if (st.day != null) parts.push('D' + st.day);
    if (st.hour != null) parts.push('H' + st.hour);
    return parts.join('·') || '';
}

/**
 * 切换归属类型时显示/隐藏归属ID输入框
 */
function obToggleOwnerId(idx){
    var typeEl = document.getElementById('obOwnerType_' + idx);
    var idEl = document.getElementById('obOwnerId_' + idx);
    if(!typeEl || !idEl) return;
    idEl.style.display = (typeEl.value === 'character' || typeEl.value === 'player') ? 'inline-block' : 'none';
}

/**
 * 观测台应物归属变更
 */
async function obTransferOwnership(idx, objectId){
    var sid = G('saveId');
    if(!sid){ log('warn', '请填写存档ID'); return; }
    if(!objectId){ log('warn', '应物ID缺失'); return; }
    
    var typeEl = document.getElementById('obOwnerType_' + idx);
    var idEl = document.getElementById('obOwnerId_' + idx);
    if(!typeEl) return;
    
    var targetType = typeEl.value;
    var targetId = (targetType === 'character' || targetType === 'player') ? (idEl ? idEl.value.trim() : '') : '';
    
    log('info', '正在变更应物归属: ' + objectId + ' → ' + targetType + ':' + targetId);
    
    try{
        // 先查找应物的 MongoDB _id
        var r = await api('GET', '/objects?saveId=' + sid + '&gameId=' + gid);
        if(!r.data.success){ log('error', '查询应物失败'); return; }
        
        var obj = null;
        var objs = r.data.data || [];
        for(var i=0; i<objs.length; i++){
            if(objs[i].objectId === objectId){ obj = objs[i]; break; }
        }
        if(!obj || !obj._id){ log('error', '未找到应物: ' + objectId); return; }
        
        var res = await api('POST', '/objects/' + obj._id + '/ownership', {
            saveId: sid,
            target: { ownerType: targetType, ownerId: targetId },
            reason: 'observatory_transfer'
        });
        
        if(res.data.success){
            log('success', '归属变更成功: ' + objectId);
            await loadArtifacts(); // 刷新应物列表
        }else{
            log('error', '归属变更失败: ' + (res.data.message || '未知错误'));
        }
    }catch(e){
        log('error', '归属变更异常: ' + e.message);
    }
}

/**
 * 层号/层名 → 中文单字（★只读镜像·非权威）
 * ★D-8 义①（2026-09-30 已批）：本表原为 4 键 `{hour,day,month,year}` 内联在 `formatLayerDistribution` 里，
 *   而 `stats.layerDistribution` 的键**就是英文 `layerType`**（`condensationChainService.js:199-200` 取
 *   `node.layerType`，值域 = 模型 enum `moment..origin` 全 9 键）⇒ 4 键表**结构性盖不住 5 个键**，
 *   缺键处 `(layerNames[key] || key)` 就**原样吐英文**（英文泄漏成品已在库）。
 *   ⇒ 补全 9 键；★权威根 = `backend/config/time-hierarchy.js` 的 `LAYER_ORDER` +
 *     `TIME_HIERARCHY.LAYER_NAMES` / `LAYER_LABEL_BY_NUM`（权威声明 =
 *     `docs/会典/66-世界数据治理层/04-天象与世界状态治理.md §3.2.1`）。
 *   ★客户端镜像（浏览器不能 require 后端·与 `public/js/qianlong-editor/axis.js` 的 `QEAxis` 同性质）⇒
 *     权威加/改层时**本表须同改**。
 */
var LAYER_LABEL_CN = {
    0: '刻', 1: '辰', 2: '日', 3: '月', 4: '年',
    5: '世', 6: '运', 7: '会', 8: '元',
    moment: '刻', hour: '辰', day: '日', month: '月', year: '年',
    era: '世', cycle: '运', epoch: '会', origin: '元'
};

function formatLayerDistribution(dist) {
    if (!dist) return '-';
    var parts = [];
    for (var key in dist) {
        // ★缺键 ⇒ 回退**中文**的「层N」/「未知层」（★不再回落英文键）：
        //   纯数字键按层号查镜像表；查不到 ⇒ 打日志 + 中文占位（判例 ③-2 失败必须响亮·③-7 不许静默）。
        var cn = LAYER_LABEL_CN[key];
        if (cn === undefined) {
            var num = parseInt(key, 10);
            cn = Number.isNaN(num) ? undefined : LAYER_LABEL_CN[num];
        }
        if (cn === undefined) {
            console.warn('[Observatory] formatLayerDistribution 未知层键（权威已加层？须同改镜像表）:', key);
            cn = '未知层';
        }
        parts.push(cn + ':' + dist[key]);
    }
    return parts.join(' ');
}

// ═══════════════════════════════════════════════════════════
// OBJ-RECALL v1.0 新增：应物视角观测台函数
// 文档：docs/归藏/离昭/应物视角六维上下文设计文档_v1.0.md §5
// ═══════════════════════════════════════════════════════════

/**
 * 加载应物六维上下文并渲染
 * @param {String} objectId - 应物 objectId
 */
async function loadObjectContext(objectId){
    var sid = G('saveId');
    var gid = G('gameId');
    if(!sid || !gid){ log('warn', '请先填写存档ID和游戏ID'); return; }
    if(!objectId){ log('warn', '请指定应物ID'); return; }

    log('info', '加载应物六维上下文: ' + objectId);
    try{
        // 1. 获取当前游戏时间
        var sr = await api('GET', '/user/saves/' + sid);
        var gameTime = { year: 1, month: 1, day: 1, hour: 0 };
        if(sr.data.success){
            var gt = sr.data.data.worldState?.gameTime || sr.data.data.data?.worldState?.gameTime || {};
            gameTime = { year: gt.year || 1, month: gt.month || 1, day: gt.day || 1, hour: gt.hour || 0 };
        }

        // 2. 查询六维上下文
        var r = await api('GET', '/games/' + gid + '/chronicle/v2/context/object?saveId=' + sid + '&objectId=' + objectId +
            '&currentYear=' + gameTime.year + '&currentMonth=' + gameTime.month + '&currentDay=' + gameTime.day + '&currentHour=' + gameTime.hour);

        if(!r.data.success){ log('error', '应物上下文查询失败'); return; }
        var ctx = r.data.data;

        // 3. 渲染各面板
        renderObjectTimeline(ctx, 'objectTimelineViewer');
        renderObjectOwnershipHistory(ctx.ownership, 'objectOwnershipViewer');
        renderObjectStateTransitions(ctx.stateTransitions, 'objectStateTransitionsViewer');

        // 4. 用 chronicle 真相源覆盖六爻面板中的六态显示
        var st = ctx.stateTransitions;
        if(st && st.history && st.history.length > 0){
            var derivedCurrent = st.history[st.history.length - 1].to || st.current || 1;
            var stateNames = {1:'源',2:'缘',3:'用',4:'转',5:'名',6:'归'};
            var hexStateEl = $('objectHexagramState');
            if(hexStateEl){
                hexStateEl.innerHTML = '<strong style="color:#888;">六态：</strong>' +
                    '<span style="color:#d4a574;">' + (stateNames[derivedCurrent] || '源') + '</span> (' + derivedCurrent + '/6)';
            }
        }

        log('success', '应物上下文加载完成: ' + objectId +
            ' | 降级层:' + (ctx._meta?.degradedLayers?.join(',') || '无') +
            ' | 静默珠:' + (ctx._meta?.emptyBeadCount || 0) +
            ' | 态变:' + (ctx._meta?.stateTransitionCount || 0));
    }catch(e){
        log('error', '加载应物上下文失败: ' + e.message);
    }
}

/**
 * 渲染应物时间轴
 * 颜色规范：
 *   - 正常珠子：白色背景
 *   - 静默珠子：灰色背景 + 🌑 标记
 *   - 态变节点：红色边框 + ⚡ 标记
 *   - 归属变更：蓝色边框 + 🔃 标记
 */
function renderObjectTimeline(context, containerId){
    var container = document.getElementById(containerId);
    if(!container) return;

    var immediate = context.immediate?.data || [];
    var essence = context.essence?.data || [];

    if(immediate.length === 0 && essence.length === 0){
        container.innerHTML = '<div class="empty-state">暂无映照记录</div>';
        return;
    }

    // 合并并按时间排序（时间近的在前）
    var allBeads = [];
    immediate.forEach(function(b){ allBeads.push({...b, _source: 'immediate'}); });
    essence.forEach(function(b){ allBeads.push({...b, _source: 'essence'}); });

    allBeads.sort(function(a, b){
        var ta = (a.spacetime?.year||0)*1000000 + (a.spacetime?.month||0)*10000 + (a.spacetime?.day||0)*100 + (a.spacetime?.hour||0);
        var tb = (b.spacetime?.year||0)*1000000 + (b.spacetime?.month||0)*10000 + (b.spacetime?.day||0)*100 + (b.spacetime?.hour||0);
        return tb - ta;
    });

    var html = '<div style="position:relative;padding-left:20px;">';
    html += '<div style="position:absolute;left:6px;top:0;bottom:0;width:2px;background:rgba(212,165,116,0.3);"></div>';

    allBeads.forEach(function(b){
        var st = b.spacetime || {};
        var timeStr = (st.year||'') + '年' + (st.month||'') + '月' + (st.day||'') + '日' + (st.hourName ? ' ' + st.hourName : '');
        var summary = b.summary || '无摘要';

        // 判断标记类型
        var isEmpty = b.metadata?._emptyBead;
        var isStateTrans = b.reflection?.stateTransition && b.reflection.stateTransition.from !== b.reflection.stateTransition.to;
        var isOwnerChange = b.metadata?._ownershipChange || b._ownershipChangeMarker;

        var marker = '';
        var borderColor = 'rgba(255,255,255,0.06)';
        var bgColor = 'rgba(255,255,255,0.03)';

        if(isOwnerChange){ marker = '🔃 '; borderColor = 'rgba(96,165,250,0.5)'; bgColor = 'rgba(96,165,250,0.05)'; }
        else if(isStateTrans){ marker = '⚡ '; borderColor = 'rgba(233,69,96,0.5)'; bgColor = 'rgba(233,69,96,0.05)'; }
        else if(isEmpty){ marker = '🌑 '; borderColor = 'rgba(136,136,136,0.3)'; bgColor = 'rgba(136,136,136,0.03)'; }

        html += '<div style="position:relative;margin-bottom:10px;padding:8px 10px;border-radius:6px;border:1px solid ' + borderColor + ';background:' + bgColor + ';">' +
            '<div style="position:absolute;left:-17px;top:10px;width:10px;height:10px;border-radius:50%;background:' + (isEmpty ? '#666' : isStateTrans ? '#e94560' : isOwnerChange ? '#60a5fa' : '#d4a574') + ';border:2px solid #1a1a2e;"></div>' +
            '<div style="font-size:10px;color:#888;margin-bottom:3px;">' + timeStr + ' · ' + (b.layerType || '辰') + '</div>' +
            '<div style="font-size:12px;color:#ccc;line-height:1.5;">' + marker + escapeHtml(summary) + '</div>' +
            '</div>';
    });

    html += '</div>';
    container.innerHTML = html;
}

/**
 * 渲染归属变迁链
 */
function renderObjectOwnershipHistory(ownership, containerId){
    var container = document.getElementById(containerId);
    if(!container) return;

    var history = ownership?.history || [];
    if(history.length === 0){
        container.innerHTML = '<div class="empty-state">暂无归属记录</div>';
        return;
    }

    var html = '<div style="display:flex;align-items:center;flex-wrap:wrap;gap:4px;padding:8px;">';
    history.forEach(function(h, idx){
        var isCurrent = idx === history.length - 1;
        var name = h.ownerName || h.ownerId || '未知';
        var dur = '';
        if(h.duration){
            if(h.duration.years > 0) dur = h.duration.years + '年';
            else if(h.duration.months > 0) dur = h.duration.months + '月';
            else if(h.duration.days > 0) dur = h.duration.days + '日';
        }

        html += '<div style="padding:4px 10px;border-radius:6px;font-size:12px;' +
            (isCurrent ? 'background:rgba(212,165,116,0.15);color:#d4a574;border:1px solid rgba(212,165,116,0.3);' : 'background:rgba(255,255,255,0.04);color:#aaa;border:1px solid rgba(255,255,255,0.06);') +
            '">' +
            '<span style="font-weight:600;">' + escapeHtml(name) + '</span>' +
            (dur ? '<span style="font-size:10px;color:#666;margin-left:4px;">(' + dur + ')</span>' : '') +
            '</div>';

        if(idx < history.length - 1){
            html += '<span style="color:#555;font-size:12px;">→</span>';
        }
    });
    html += '</div>';
    container.innerHTML = html;
}

/**
 * 渲染六态推进轨迹
 */
function renderObjectStateTransitions(transitions, containerId){
    var container = document.getElementById(containerId);
    if(!container) return;

    var history = transitions?.history || [];
    var current = transitions?.current || 1;
    // 防御：如果 history 有数据，从最后一次态变推导 current（chronicle 为真相源）
    if(history.length > 0){
        var last = history[history.length - 1];
        if(last && last.to) current = last.to;
    }
    var stateNames = {1:'源',2:'缘',3:'用',4:'转',5:'名',6:'归'};

    var html = '<div style="padding:10px;">';

    // 六态进度条
    html += '<div style="display:flex;align-items:center;gap:4px;margin-bottom:12px;">';
    for(var s = 1; s <= 6; s++){
        var isActive = s <= current;
        var isCurrent = s === current;
        html += '<div style="flex:1;text-align:center;padding:6px 0;border-radius:4px;font-size:12px;' +
            (isCurrent ? 'background:rgba(212,165,116,0.25);color:#d4a574;font-weight:600;border:1px solid rgba(212,165,116,0.4);' :
             isActive ? 'background:rgba(212,165,116,0.08);color:#aaa;border:1px solid rgba(212,165,116,0.15);' :
             'background:rgba(255,255,255,0.02);color:#555;border:1px solid rgba(255,255,255,0.04);') +
            '">' + stateNames[s] + '</div>';
    }
    html += '</div>';

    // 历史轨迹
    if(history.length > 0){
        html += '<div style="font-size:11px;color:#888;line-height:1.8;">';
        history.forEach(function(h){
            html += '<div>' +
                '<span style="color:#666;">' + h.at + '</span> ' +
                '<span style="color:#aaa;">' + stateNames[h.from] + '→' + stateNames[h.to] + '</span> ' +
                '<span style="color:#555;">(' + (h.reason || '') + ')</span>' +
                '</div>';
        });
        html += '</div>';
    } else {
        html += '<div class="empty-state" style="padding:6px;">暂无态变记录</div>';
    }

    html += '</div>';
    container.innerHTML = html;
}

