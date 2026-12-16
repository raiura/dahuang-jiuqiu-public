
function renderBeadYao(bead){
    var beadId = bead._id || bead.entryId;
    var aura = bead.beadManifest?.aura;
    var yaoProfile = bead.yaoProfile;

    // 无象数数据 → 隐藏
    if(!aura?.hexagram && !yaoProfile?.hexagram){
        var el = document.getElementById('bead-yao-' + beadId);
        if(el) el.style.display = 'none';
        return;
    }

    var hexName = aura?.hexagram || yaoProfile?.hexagram || '--';
    var yaoArray = aura?.yaoStates || yaoProfile?.yaoArray || [0,0,0,0,0,0];
    var hostLine = aura?.hostLine ?? yaoProfile?.nayia?.lines?.find(function(l){ return l.isHost; })?.lineIndex ?? -1;
    var guestLine = aura?.guestLine ?? yaoProfile?.nayia?.lines?.find(function(l){ return l.isGuest; })?.lineIndex ?? -1;

    // 显示象数区块
    var beadYaoEl = document.getElementById('bead-yao-' + beadId);
    if(beadYaoEl) beadYaoEl.style.display = 'block';

    // ① 填充卦名和卦象符号
    var guaNameEl = document.getElementById('yao-gua-name-' + beadId);
    if(guaNameEl) guaNameEl.textContent = hexName;

    var guaSymbolEl = document.getElementById('yao-gua-symbol-' + beadId);
    if(guaSymbolEl) guaSymbolEl.textContent = guaSymbols[hexName] || '';

    // ② 六爻图形渲染（从下到上：index 0=初爻在最下方，i=5 上爻在最上方）
    var linesContainer = document.getElementById('yao-lines-' + beadId);
    if(linesContainer){
        linesContainer.innerHTML = '';

        // 校验 yaoArray 长度
        if(yaoArray.length !== 6){
            console.warn('[renderBeadYao] yaoArray length != 6 for ' + beadId + ', using fallback');
            while(yaoArray.length < 6) yaoArray.push(0);
            yaoArray.length = 6;
        }

        var lineLabels = ['上爻', '五爻', '四爻', '三爻', '二爻', '初爻'];

        var yaoOffsets = yaoProfile?.yaoOffsets || [];
        for(var i = 5; i >= 0; i--){
            var isYang = yaoArray[i] === 1;
            var isHost = i === hostLine;
            var isGuest = i === guestLine;
            var isMoving = yaoOffsets.includes(i);

            var lineDiv = document.createElement('div');
            lineDiv.className = 'yao-line' +
                (isHost ? ' yao-host' : '') +
                (isGuest ? ' yao-guest' : '') +
                (isMoving ? ' yao-moving' : '');
            lineDiv.setAttribute('data-label', lineLabels[5 - i]);

            if(isYang){
                lineDiv.innerHTML = '<div class="yao-yang"></div>';
            } else {
                lineDiv.innerHTML = '<div class="yao-yin"></div>';
            }

            linesContainer.appendChild(lineDiv);
        }
    }

    // ③ 五行旺衰
    var wuxing = yaoProfile?.wuxing;
    var wuxingContainer = document.getElementById('yao-wuxing-' + beadId);
    if(wuxingContainer){
        if(wuxing?.lines?.length > 0){
            var elementScores = {};
            var elementCount = {};
            for(var wi = 0; wi < wuxing.lines.length; wi++){
                var line = wuxing.lines[wi];
                if(!line.element) continue;
                var score = line.strengthLevel === '旺' ? 1 :
                            line.strengthLevel === '相' ? 0.7 :
                            line.strengthLevel === '休' ? 0.4 :
                            line.strengthLevel === '囚' ? 0.2 : 0.05;
                elementScores[line.element] = (elementScores[line.element] || 0) + score;
                elementCount[line.element] = (elementCount[line.element] || 0) + 1;
            }
            var elements = ['木', '火', '土', '金', '水'];
            var maxScore = 0.01;
            for(var ei = 0; ei < elements.length; ei++){
                var e = elements[ei];
                var avg = (elementScores[e] || 0) / (elementCount[e] || 1);
                if(avg > maxScore) maxScore = avg;
            }

            var wuxingHtml = '';
            for(var ej = 0; ej < elements.length; ej++){
                var elem = elements[ej];
                var avg = (elementScores[elem] || 0) / (elementCount[elem] || 1);
                var pct = Math.round((avg / maxScore) * 100);
                var wuxingClass = '';
                if(elem === '木') wuxingClass = 'wuxing-wood';
                else if(elem === '火') wuxingClass = 'wuxing-fire';
                else if(elem === '土') wuxingClass = 'wuxing-earth';
                else if(elem === '金') wuxingClass = 'wuxing-metal';
                else if(elem === '水') wuxingClass = 'wuxing-water';

                wuxingHtml += '<div class="wuxing-bar ' + wuxingClass + '">' +
                    '<span class="wuxing-label">' + elem + '</span>' +
                    '<div class="wuxing-track"><div class="wuxing-fill" style="width:' + pct + '%"></div></div>' +
                    '</div>';
            }
            wuxingContainer.innerHTML = wuxingHtml;
            wuxingContainer.style.display = 'block';
        } else {
            wuxingContainer.style.display = 'none';
        }
    }

    // ④ 纳甲六亲表（Task-4.3：增加爻辞列）
    var nayiaLines = yaoProfile?.nayia?.lines || [];
    var hexagramName = yaoProfile?.hexagram || '';
    var nayiaContainer = document.getElementById('yao-nayia-' + beadId);
    if(nayiaContainer){
        if(nayiaLines.length > 0){
            var sortedLines = nayiaLines.slice().sort(function(a, b){ return a.lineIndex - b.lineIndex; });
            var tbody = nayiaContainer.querySelector('tbody');
            if(tbody){
                var tbodyHtml = '';
                for(var ni = 0; ni < sortedLines.length; ni++){
                    var l = sortedLines[ni];
                    var lineName = ['初爻','二爻','三爻','四爻','五爻','上爻'][l.lineIndex] || '--';
                    var rowClass = (l.isHost ? 'nayia-host ' : '') + (l.isGuest ? 'nayia-guest' : '');
                    
                    // Task-4.3: 爻辞查询占位符
                    var yaoTextPlaceholder = '<span class="yao-text-loading" onclick="event.stopPropagation();loadYaoTextForRow(this.parentNode.parentNode)">点击查看爻辞</span>';
                    
                    tbodyHtml += '<tr class="' + rowClass + '" data-line-index="' + l.lineIndex + '" data-hexagram="' + escapeHtml(hexagramName) + '" data-position="' + l.lineIndex + '" onclick="loadYaoTextForRow(this)" style="cursor:pointer;">' +
                        '<td>' + lineName + '</td>' +
                        '<td>' + (l.stemBranch || '--') + '</td>' +
                        '<td>' + (l.relationType || '--') + '</td>' +
                        '<td>' + (l.isHost ? '世' : l.isGuest ? '应' : '') + '</td>' +
                        '<td class="nayia-yao-text-col">' + yaoTextPlaceholder + '</td>' +
                        '</tr>';
                }
                tbody.innerHTML = tbodyHtml;
                
                // Task-4.3: 自动加载世爻/应爻行的爻辞
                autoLoadFirstYaoText(tbody, hexagramName);
            }
            nayiaContainer.style.display = 'block';
        } else {
            nayiaContainer.style.display = 'none';
        }
    }
}

async function loadYaoTextForRow(rowEl){
    var hexagram = rowEl.getAttribute('data-hexagram');
    var positionIdx = parseInt(rowEl.getAttribute('data-position'));
    var cell = rowEl.querySelector('.nayia-yao-text-col');
    if(!cell || !hexagram) return;
    
    // 如果已经加载过，不再重复请求
    if(cell.getAttribute('data-loaded') === 'true') return;
    
    cell.innerHTML = '<span class="yao-text-loading">加载中...</span>';
    
    try{
        var r = await api('GET', '/games/' + G('gameId') + '/chronicle/hexagram/' + encodeURIComponent(hexagram) + '/yao-texts?includeEmpty=false');
        if(r.data.success && r.data.data){
            var lines = r.data.data.lines || [];
            var positionNames = ['初爻','二爻','三爻','四爻','五爻','上爻'];
            var match = lines.find(function(l){ return l.positionName === positionNames[positionIdx]; });
            if(match && match.text && match.text !== '(爻辞待填充)'){
                cell.innerHTML = '<span class="yao-text-filled" title="' + escapeHtml(match.text) + '">' + escapeHtml(truncateYaoText(match.text, 20)) + '</span>';
                cell.setAttribute('data-loaded', 'true');
                cell.setAttribute('data-full-text', match.text);
                // 双击展开完整爻辞
                cell.ondblclick = function(e){ e.stopPropagation(); showYaoTextModal(hexagram, match.positionName, match.text, match.authorNote); };
            }else{
                cell.innerHTML = '<span class="yao-text-empty" onclick="event.stopPropagation();">（爻辞待填充）</span>';
            }
        }else{
            cell.innerHTML = '<span class="yao-text-error">加载失败</span>';
        }
    }catch(e){
        cell.innerHTML = '<span class="yao-text-error">加载失败</span>';
        console.error('[YaoText] 加载失败:', e);
    }
}

function autoLoadFirstYaoText(tbody, hexagramName){
    if(!hexagramName) return;
    var firstRow = tbody.querySelector('tr.nayia-host, tr.nayia-guest');
    if(!firstRow) firstRow = tbody.querySelector('tr');
    if(firstRow){
        // 延迟自动加载，避免阻塞首次渲染
        setTimeout(function(){ loadYaoTextForRow(firstRow); }, 500);
    }
}

function truncateYaoText(text, maxLen){
    if(!text || text.length <= maxLen) return text || '';
    return text.substring(0, maxLen) + '...';
}

function showYaoTextModal(hexagram, position, text, authorNote){
    var content = hexagram + ' · ' + position + '\n\n' + text;
    if(authorNote) content += '\n\n【作者注】' + authorNote;
    alert(content);
}

async function refreshYao(){
    var cid = G('characterId');
    var sid = G('saveId');

    log('info', '刷新变爻面板...');
    try{
        // 先获取 worldState 用于五行旺衰
        var worldMonth = 1;
        if(sid){
            try{
                var r2 = await api('GET', '/user/saves/' + sid);
                if(r2.data.success){
                    var ws = r2.data.data.worldState || r2.data.data.data?.worldState || {};
                    var gt = ws.gameTime || {};
                    worldMonth = gt.month || 1;
                }
            }catch(ee){ /* ignore */ }
        }

        // === 查询玩家自身卦象（从 /user/character-card 获取）===
        // 玩家角色与 NPC 角色解耦：即使未选择 NPC，也要展示玩家自己
        if(sid){
            try{
                var rp = await api('GET', '/user/character-card?saveId=' + sid);
                if(rp.data.success && rp.data.data){
                    var playerData = rp.data.data;
                    renderPlayerHex(playerData);
                    log('info', '玩家卦象: ' + (playerData.name || '未命名') + ' / ' + (playerData.congenital?.hexagram?.name || '未设定'));
                }else{
                    $('playerHex').innerHTML = '<div class="empty-state">尚未设定玩家卦象<br><span style="font-size:11px;">前往「角色预设」页面设定先天卦象</span></div>';
                    $('playerYao').innerHTML = '<div class="empty-state">无六爻数据</div>';
                }
            }catch(e){
                log('warn', '查询玩家卦象失败: ' + e.message);
                $('playerHex').innerHTML = '<div class="empty-state">查询失败</div>';
                $('playerYao').innerHTML = '<div class="empty-state">查询失败</div>';
            }
        }

        // 查询 NPC 角色先天命盘（需要选择角色）
        if(cid){
            var r1 = await api('GET', '/characters/' + cid);
            if(r1.data.success && r1.data.data){
                var charData = r1.data.data;
                var c = charData.congenital || {};
                // 八卦→五行映射（用于推导 element）
                var trigramToWuxing = {'乾':'金','兑':'金','震':'木','巽':'木','坎':'水','离':'火','艮':'土','坤':'土'};
                var upperTrigram = c.hexagram?.upperTrigram || '';
                var derivedElement = trigramToWuxing[upperTrigram] || '--';
                // 组装 renderCongenitalHex 期望的数据结构
                var hexData = {
                    hexagram: {
                        name: c.hexagram?.name || c.hexagram || '--',
                        symbol: c.hexagram?.symbol || '',
                        element: derivedElement
                    },
                    sixYao: (c.sixYao || []).map(function(y){
                        // 从 position（如初九/六二）推断阴阳
                        var isYang = y.position && y.position.includes('九');
                        return {
                            nature: isYang ? 'Yang' : 'Yin',
                            type: isYang ? 'yang' : 'yin',
                            isChanged: false,
                            position: y.position || '',
                            text: y.text || y.physicalDetail || y.systemXin || y.systemXing || ''
                        };
                    })
                };
                // 若 sixYao 不足6条，补齐
                while(hexData.sixYao.length < 6){
                    hexData.sixYao.push({ nature: 'Yang', type: 'yang', isChanged: false });
                }
                // 缓存先天六爻供后天变爻推导
                cachedCongenitalSixYao = hexData.sixYao.slice();
                renderCongenitalHex(hexData, worldMonth);
                log('info', '先天命盘: ' + hexData.hexagram.name + ' ' + hexData.hexagram.symbol + ' · ' + derivedElement + '炁');
            }else{
                log('warn', '查询角色先天命盘失败: ' + (r1.data.message || '未知错误'));
                $('congenitalHex').innerHTML = '<div class="empty-state">无先天命盘数据</div>';
            }

            // 【存档隔离】查询角色后天变爻（存档级）
            var acquiredRendered = false;
            if(sid){
                var r1b = await api('GET', '/characters/' + cid + '?saveId=' + sid);
                if(r1b.data.success && r1b.data.data.acquired && r1b.data.data.acquired.currentHexagram){
                    renderAcquiredFromState(r1b.data.data.acquired, cachedCongenitalSixYao);
                    acquiredRendered = true;
                    log('info', '后天变爻（存档级）: ' + r1b.data.data.acquired.currentHexagram);
                }
            }

            // 查询命星共振
            if(sid){
                var r2b = await api('GET', '/user/saves/' + sid);
                if(r2b.data.success){
                    var ws = r2b.data.data.worldState || r2b.data.data.data?.worldState || {};
                    var gt = ws.gameTime || {};
                    var worldState = {
                        month: gt.month || 1,
                        day: gt.day || 1,
                        hour: gt.hour || 0,
                        hourName: gt.hourName || '--',
                        currentLocation: ws.currentLocation || '--'
                    };
                    try{
                        var r3 = await api('POST', '/characters/' + cid + '/celestial/resonance', {worldState: worldState});
                        if(r3.data.success){
                            renderResonance(r3.data.data);
                        }else{
                            log('warn', '命星共振计算失败: ' + (r3.data.message || '未知错误'));
                            renderResonance({resonance: {level: 'none', score: 0}});
                        }
                    }catch(e){
                        log('warn', '命星共振请求失败: ' + e.message);
                        renderResonance({resonance: {level: 'none', score: 0}});
                    }
                }
            }

            // 查询最新的experience珠子作为后天变爻——仅当存档级后天未渲染时兜底（2026-08-25 修：
            // 旧逻辑无条件用 experience 珠覆盖，新珠子 yaoChange 无卦名字段→显示『--』盖掉存档级雷火丰）
            if(!acquiredRendered){
                var gid = G('gameId');
                var r4 = await api('GET', '/games/' + gid + '/chronicle/v2/beads?saveId=' + sid + '&eventType=experience&characterId=' + cid + '&limit=1');
                if(r4.data.success && r4.data.data?.beads?.length){
                    var exp = r4.data.data.beads[0];
                    if(exp.yaoChange || exp.yaoAnchor){
                        renderAcquiredHex(exp);
                    }
                }
            }
        } else {
            // 未选择 NPC 时清空 NPC 面板，避免旧角色数据残留
            $('congenitalHex').innerHTML = '<div class="empty-state">请选择一位角色查看命盘</div>';
            $('congenitalYao').innerHTML = '';
            $('acquiredHex').innerHTML = '';
            $('acquiredYao').innerHTML = '';
            renderResonance({resonance: {level: 'none', score: 0}});
            cachedCongenitalSixYao = null;
        }

        log('success', '变爻面板刷新完成');
        setTimeout(updateYaoPanelScrollHint, 100);
    }catch(e){
        log('error', '刷新变爻失败: ' + e.message);
    }
}

function updateYaoPanelScrollHint(){
    var panel = document.querySelector('.yao-panel');
    if(!panel) return;
    if(panel.scrollHeight > panel.clientHeight + 5){
        panel.classList.add('has-more');
    } else {
        panel.classList.remove('has-more');
    }
}

function getWuxingWangshuai(month){
    var ws = WUXING_WANGSHUAI[month] || WUXING_WANGSHUAI[1];
    return '<span style="color:#e94560;">旺:' + ws.旺 + '</span> · <span style="color:#fbbf24;">相:' + ws.相 + '</span> · <span style="color:#60a5fa;">休:' + ws.休 + '</span> · <span style="color:#888;">囚:' + ws.囚 + '</span> · <span style="color:#555;">死:' + ws.死 + '</span>';
}

function renderCongenitalHex(data, worldMonth){
    var hex = data?.hexagram || {};
    var name = hex.name || '--';
    var symbol = hex.symbol || '';
    var month = worldMonth || 1;
    $('congenitalHex').innerHTML =
        '<div class="hexagram-name">' + name + ' ' + symbol + '</div>' +
        '<div class="hexagram-sub">先天本命 · ' + (hex.element || '--') + '炁 · ' + getWuxingWangshuai(month) + '</div>';

    // 六爻 + 爻辞
    var yao = data?.sixYao || [];
    var yaoHtml = '';
    for(var i = 5; i >= 0; i--){
        var y = yao[i] || {};
        var isYang = y.nature === 'Yang' || y.type === 'yang';
        var changed = y.isChanged || false;
        yaoHtml += '<div class="yao-line ' + (isYang ? 'yang' : 'yin') + (changed ? ' changed' : '') + '">' +
            '<span class="yao-pos">' + (i + 1) + '爻</span>' +
            '<div class="yao-line-bar"></div>' +
            '<span class="yao-status ' + (changed ? 'changed' : '') + '">' + (changed ? '变 ✦' : (isYang ? '阳' : '阴')) + '</span>' +
        '</div>';
        if(y.text){
            yaoHtml += '<div style="font-size:10px;color:#888;padding:2px 0 6px 24px;line-height:1.4;">' + escapeHtml(y.text) + '</div>';
        }
    }
    $('congenitalYao').innerHTML = yaoHtml || '<div class="empty-state">无六爻数据</div>';
}

// ═══════ 玩家自身卦象渲染 ═══════
function renderPlayerHex(playerData){
    var c = playerData.congenital || {};
    var hex = c.hexagram || {};
    var name = hex.name || '--';
    var symbol = hex.symbol || '';
    var upper = hex.upperTrigram || '';
    var lower = hex.lowerTrigram || '';
    var primordial = hex.primordialNumber || '--';

    var playerName = playerData.name || '未命名';
    var hasHex = name && name !== '--';
    $('playerHex').innerHTML =
        '<div style="font-size:12px;color:var(--success);font-weight:500;margin-bottom:2px;">👤 ' + escapeHtml(playerName) + '</div>' +
        '<div class="hexagram-name">' + (hasHex ? (name + ' ' + symbol).trim() : '先天卦象未设定') + '</div>' +
        '<div class="hexagram-sub">' +
            (hasHex ? (
                (upper ? '上卦：' + upper + ' · ' : '') +
                (lower ? '下卦：' + lower + ' · ' : '') +
                '先天数：' + primordial
            ) : '前往「角色预设」页面选择上下卦并推演先天') +
        '</div>';

    // 六爻渲染（与 congenitalYao 类似）
    var sixYao = c.sixYao || [];
    var yaoHtml = '';
    if(sixYao.length === 6){
        for(var i = 5; i >= 0; i--){
            var y = sixYao[i] || {};
            var isYang = y.position && y.position.includes('九');
            yaoHtml += '<div class="yao-line ' + (isYang ? 'yang' : 'yin') + '">' +
                '<span class="yao-pos">' + (y.position || (i + 1) + '爻') + '</span>' +
                '<div class="yao-line-bar"></div>' +
                '<span class="yao-status">' + (isYang ? '阳' : '阴') + '</span>' +
            '</div>';
            if(y.bodyCoordinate || y.physicalDetail){
                yaoHtml += '<div style="font-size:10px;color:#888;padding:2px 0 6px 24px;line-height:1.4;">' +
                    escapeHtml((y.bodyCoordinate || '') + (y.physicalDetail ? ' · ' + y.physicalDetail : '')) +
                '</div>';
            }
        }
    }
    $('playerYao').innerHTML = yaoHtml || '<div class="empty-state">无六爻数据</div>';

    // 后天显影（acquiredObservation）+ 象物锚点 + 命盘摘要
    var acquired = playerData.acquiredObservation || {};
    var acquiredEl = $('playerAcquired');
    var html = '';

    // ── 后天维度 ──
    if(acquired.dominantHexagram){
        var dimTexts = [];
        var dims = acquired.dimensions || {};
        if(dims.interventionDepth) dimTexts.push('介入 ' + dims.interventionDepth.bias + '(' + dims.interventionDepth.value.toFixed(2) + ')');
        if(dims.emotionalExpression) dimTexts.push('情感 ' + dims.emotionalExpression.bias + '(' + dims.emotionalExpression.value.toFixed(2) + ')');
        if(dims.timeOrientation) dimTexts.push('时间 ' + dims.timeOrientation.bias + '(' + dims.timeOrientation.value.toFixed(2) + ')');
        if(dims.spaceOrientation) dimTexts.push('空间 ' + dims.spaceOrientation.bias + '(' + dims.spaceOrientation.value.toFixed(2) + ')');
        html += '<div style="font-weight:600;color:var(--success);margin-bottom:4px;">📜 后天显影：' + acquired.dominantHexagram + '</div>' +
            '<div style="font-size:11px;">' + dimTexts.join(' · ') + '</div>';
        if(acquired.trajectory && acquired.trajectory.length){
            var recent = acquired.trajectory.slice(-3);
            html += '<div style="margin-top:6px;font-size:10px;color:#888;">最近偏移：' +
                recent.map(function(t){ return t.fromHexagram + '→' + t.toHexagram; }).join(' · ') +
                '</div>';
        }
    }

    // ── 象物锚点 / 命星 ──
    var oa = c.objectAnchors || {};
    var cel = oa.celestial || {};
    var star = cel.star || {};
    if(star.name){
        if(html) html += '<div style="margin:8px 0;border-top:1px solid rgba(255,255,255,0.06);"></div>';
        html += '<div style="font-size:11px;">' +
            '<span style="color:var(--primary-light);font-weight:500;">⭐ ' + escapeHtml(star.name) + '</span>' +
            (star.alias ? ' · ' + escapeHtml(star.alias) : '') +
            (star.element ? ' · ' + escapeHtml(star.element) : '') +
            (cel.bond && cel.bond.strength !== undefined ? ' · 羁绊 ' + (cel.bond.strength * 100).toFixed(0) + '%' : '') +
            '</div>';
        if(oa.nearBody || oa.farObject){
            html += '<div style="font-size:10px;color:#888;margin-top:2px;">' +
                (oa.nearBody ? '近身：' + escapeHtml(oa.nearBody.substring(0, 20)) : '') +
                (oa.farObject ? ' · 远物：' + escapeHtml(oa.farObject.substring(0, 20)) : '') +
                '</div>';
        }
    }

    // ── 命盘摘要 ──
    var mp = playerData.mingPan || {};
    if(mp.bazi && mp.bazi.year){
        if(html) html += '<div style="margin:8px 0;border-top:1px solid rgba(255,255,255,0.06);"></div>';
        var b = mp.bazi;
        html += '<div style="font-size:10px;color:#888;">八字：' +
            (b.year.gan || '') + (b.year.zhi || '') + ' · ' +
            (b.month.gan || '') + (b.month.zhi || '') + ' · ' +
            (b.day.gan || '') + (b.day.zhi || '') + ' · ' +
            (b.hour.gan || '') + (b.hour.zhi || '') + '</div>';
        if(mp.mingGong){
            html += '<div style="font-size:10px;color:#888;">命宫 ' + mp.mingGong.position + ' · 身宫 ' + (mp.shenGong ? mp.shenGong.position : '--') + '</div>';
        }
    }

    if(html){
        acquiredEl.innerHTML = html;
        acquiredEl.style.display = 'block';
    }else{
        acquiredEl.style.display = 'none';
    }
}

function renderAcquiredHex(bead){
    var yc = bead.yaoChange || bead.yaoAnchor || {};
    var hexName = yc.acquiredHexagram || yc.currentHexagram || '--';
    var congenital = yc.congenitalHexagram || '--';
    $('acquiredHex').innerHTML =
        '<div class="hexagram-name">' + hexName + '</div>' +
        '<div class="hexagram-sub">后天变爻 · 源自 ' + congenital + '</div>';

    var changed = yc.changedPositions || [];
    var yaoHtml = '';
    for(var i = 5; i >= 0; i--){
        var isChanged = changed.indexOf(i + 1) !== -1 || changed.indexOf(i) !== -1;
        yaoHtml += '<div class="yao-line yang ' + (isChanged ? 'changed' : '') + '">' +
            '<span class="yao-pos">' + (i + 1) + '爻</span>' +
            '<div class="yao-line-bar"></div>' +
            '<span class="yao-status ' + (isChanged ? 'changed' : '') + '">' + (isChanged ? '变 ✦' : '--') + '</span>' +
        '</div>';
    }
    $('acquiredYao').innerHTML = yaoHtml;
}

function renderAcquiredFromState(acquired, congenitalSixYao){
    var hexName = acquired.currentHexagram || '--';
    var symbol = acquired.symbol || '';
    $('acquiredHex').innerHTML =
        '<div class="hexagram-name">' + hexName + ' ' + symbol + '</div>' +
        '<div class="hexagram-sub">后天变爻 · 存档级</div>';

    // Y-E3 观法二（2026-08-25）：显影爻辞（manifestations = { yaoIndex: 显影文本 }）——
    // 日/月/年复核覆写该爻后天显影（九为色）；观测台角色卦象区同步显示
    var YAO_NAMES = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'];
    var mf = acquired.manifestations || {};
    var mfKeys = Object.keys(mf).filter(function(k){ return mf[k]; }).sort(function(a, b){ return Number(a) - Number(b); });
    if(mfKeys.length > 0){
        var mfHtml = '<div class="manifestations-list" style="margin-top:8px;">';
        mfKeys.forEach(function(k){
            var idx = Number(k);
            mfHtml += '<div class="manifestation-item"><span class="manifestation-yao">' + (YAO_NAMES[idx] || '爻' + k) + '</span><span class="manifestation-text">' + mf[k] + '</span></div>';
        });
        mfHtml += '</div>';
        $('acquiredHex').innerHTML += mfHtml;
    }

    // 从 yaoHistory 推导变爻位置
    var changedPositions = [];
    if(acquired.yaoHistory && acquired.yaoHistory.length > 0){
        acquired.yaoHistory.forEach(function(h){
            if(h.changedYao && Array.isArray(h.changedYao)){
                h.changedYao.forEach(function(pos){
                    if(changedPositions.indexOf(pos) === -1) changedPositions.push(pos);
                });
            }
        });
    }
    // 兼容旧字段 changedPositions
    if(acquired.changedPositions && acquired.changedPositions.length > 0){
        acquired.changedPositions.forEach(function(pos){
            if(changedPositions.indexOf(pos) === -1) changedPositions.push(pos);
        });
    }

    var yao = acquired.sixYao || [];
    var yaoHtml = '';
    if(yao.length >= 6){
        for(var i = 5; i >= 0; i--){
            var y = yao[i] || {};
            var isYang = y.nature === 'Yang' || y.type === 'yang';
            var changed = y.isChanged || false;
            yaoHtml += '<div class="yao-line ' + (isYang ? 'yang' : 'yin') + (changed ? ' changed' : '') + '">' +
                '<span class="yao-pos">' + (i + 1) + '爻</span>' +
                '<div class="yao-line-bar"></div>' +
                '<span class="yao-status ' + (changed ? 'changed' : '') + '">' + (changed ? '变 ✦' : (isYang ? '阳' : '阴')) + '</span>' +
            '</div>';
        }
    } else if(congenitalSixYao && congenitalSixYao.length >= 6){
        // 基于先天六爻 + 变爻位置推导后天六爻
        for(var i = 5; i >= 0; i--){
            var cy = congenitalSixYao[i] || {};
            var isYang = cy.nature === 'Yang' || cy.type === 'yang';
            var isChanged = changedPositions.indexOf(i + 1) !== -1;
            // 变爻：阴阳翻转
            var finalYang = isChanged ? !isYang : isYang;
            yaoHtml += '<div class="yao-line ' + (finalYang ? 'yang' : 'yin') + (isChanged ? ' changed' : '') + '">' +
                '<span class="yao-pos">' + (i + 1) + '爻</span>' +
                '<div class="yao-line-bar"></div>' +
                '<span class="yao-status ' + (isChanged ? 'changed' : '') + '">' + (isChanged ? '变 ✦' : (finalYang ? '阳' : '阴')) + '</span>' +
            '</div>';
        }
    } else {
        // 最终 fallback：仅显示变爻标记，其余未知
        for(var i = 5; i >= 0; i--){
            var isChanged = changedPositions.indexOf(i + 1) !== -1;
            yaoHtml += '<div class="yao-line yang ' + (isChanged ? 'changed' : '') + '">' +
                '<span class="yao-pos">' + (i + 1) + '爻</span>' +
                '<div class="yao-line-bar"></div>' +
                '<span class="yao-status ' + (isChanged ? 'changed' : '') + '">' + (isChanged ? '变 ✦' : '--') + '</span>' +
            '</div>';
        }
    }
    $('acquiredYao').innerHTML = yaoHtml;
}

/**
 * 应物六爻渲染（先天 only）
 * 设计文档：docs/归藏/离昭/应物视角六维上下文设计文档_v1.0.md §5.1
 * 原则：应物只有先天卦，无后天变爻。六爻图形只画先天。
 *
 * @param {String} containerId - 容器元素ID
 * @param {Object} objectInfo - 应物信息 { congenital: { hexagram, element }, sixStates: { current } }
 */
function renderObjectHexagram(containerId, objectInfo){
    var container = document.getElementById(containerId);
    if(!container) return;

    var element = objectInfo?.congenital?.element || '--';
    var state = objectInfo?.sixStates?.current || 1;
    var stateNames = {1:'源',2:'缘',3:'用',4:'转',5:'名',6:'归'};
    var stateName = stateNames[state] || '源';

    // 先天卦爻名（初九→上九，适用于乾卦；其他卦根据阴阳调整）
    var yaoNames = {
        yang: ['初九','九二','九三','九四','九五','上九'],
        yin: ['初六','六二','六三','六四','六五','上六']
    };

    // 从卦名或上下卦推导 yaoArray 和卦名
    var hexagramToYao = {
        '乾为天': [1,1,1,1,1,1], '坤为地': [0,0,0,0,0,0],
        '震为雷': [0,0,1,0,0,1], '巽为风': [1,1,0,1,1,0],
        '坎为水': [0,1,0,0,1,0], '离为火': [1,0,1,1,0,1],
        '艮为山': [0,0,1,1,0,0], '兑为泽': [1,1,0,0,1,1]
    };
    var trigramToYao = {
        '乾': [1,1,1], '坤': [0,0,0],
        '震': [0,0,1], '巽': [1,1,0],
        '坎': [0,1,0], '离': [1,0,1],
        '艮': [0,0,1], '兑': [1,1,0]
    };

    var hexagram = objectInfo?.congenital?.hexagram?.name;
    var yaoArray = [1,1,1,1,1,1];

    if(hexagram && hexagramToYao[hexagram]){
        yaoArray = hexagramToYao[hexagram];
    } else {
        // 尝试从上下卦推导
        var upper = objectInfo?.congenital?.hexagram?.upperTrigram;
        var lower = objectInfo?.congenital?.hexagram?.lowerTrigram;
        if(upper && lower && trigramToYao[upper] && trigramToYao[lower]){
            yaoArray = trigramToYao[lower].concat(trigramToYao[upper]);
            // 推导卦名
            var trigramNames = {
                '乾乾':'乾为天','坤坤':'坤为地','震震':'震为雷','巽巽':'巽为风',
                '坎坎':'坎为水','离离':'离为火','艮艮':'艮为山','兑兑':'兑为泽',
                '乾坤':'天地否','坤乾':'地天泰','震巽':'雷风恒','巽震':'风雷益',
                '坎离':'水火既济','离坎':'火水未济','艮兑':'山泽损','兑艮':'泽山咸'
            };
            hexagram = trigramNames[lower+upper] || (lower + upper);
        } else {
            hexagram = hexagram || '--';
        }
    }

    var symbol = guaSymbols[hexagram] || '';

    var html = '<div style="padding:12px;">';
    // 卦名头
    html += '<div style="font-size:16px;font-weight:600;color:#d4a574;margin-bottom:8px;">' +
        escapeHtml(hexagram) + ' ' + symbol + ' · ' + escapeHtml(element) +
        '</div>';

    // 六爻图形（从上爻到下爻显示，但数组 index 5=上爻，0=初爻）
    html += '<div style="display:flex;flex-direction:column;align-items:center;gap:6px;margin:10px 0;">';
    for(var i = 5; i >= 0; i--){
        var isYang = yaoArray[i] === 1;
        var lineName = isYang ? yaoNames.yang[i] : yaoNames.yin[i];
        var lineHtml = isYang
            ? '<div style="width:120px;height:4px;background:#d4a574;border-radius:2px;"></div>'
            : '<div style="width:120px;height:4px;display:flex;gap:8px;"><div style="flex:1;height:4px;background:#888;border-radius:2px;"></div><div style="flex:1;height:4px;background:#888;border-radius:2px;"></div></div>';

        html += '<div style="display:flex;align-items:center;gap:10px;">' +
            '<span style="font-size:11px;color:#666;width:32px;text-align:right;">' + lineName + '</span>' +
            lineHtml +
            '</div>';
    }
    html += '</div>';

    // 六态 + 归属
    html += '<div style="font-size:12px;color:#aaa;line-height:1.6;margin-top:8px;">' +
        '<div id="objectHexagramState"><strong style="color:#888;">六态：</strong>' + stateName + ' (' + state + '/6)</div>' +
        '<div style="font-size:11px;color:#666;margin-top:4px;">⚠️ 应物无后天变爻，只显先天</div>' +
        '<div style="font-size:11px;color:#555;">邵雍：先天为体，后天为用</div>' +
        '</div>';

    html += '</div>';
    container.innerHTML = html;
}

function renderResonance(data, prefix){
    var res = data?.resonance || {};
    var level = res.level || 'none';
    var score = res.score || 0;

    // v1.0 修正：新等级映射（同步后端 RESONANCE_LEVEL_THRESHOLDS）
    var levelLabels = {
        strong: '强共振', weak: '弱共振', neutral: '中性', suppressed: '压制', none: '无共振'
    };
    var levelClasses = {
        strong: 'high', weak: 'medium', neutral: 'low', suppressed: 'low', none: 'low'
    };

    var fill = prefix ? $(prefix + 'resonanceFill') : $('resonanceFill');
    var levelEl = prefix ? $(prefix + 'resonanceLevel') : $('resonanceLevel');
    var scoreEl = prefix ? $(prefix + 'resonanceScore') : $('resonanceScore');

    if(fill) fill.className = 'resonance-fill ' + (levelClasses[level] || 'low');
    if(levelEl) levelEl.textContent = levelLabels[level] || '无共振';
    if(scoreEl) scoreEl.textContent = score.toFixed(2);
}

// ═══════ 观测面板页签化（Task-1） ═══════

function switchYaoTab(tabName){
    document.querySelectorAll('.yao-tab').forEach(function(tab){
        tab.classList.toggle('active', tab.dataset.tab === tabName);
    });
    document.querySelectorAll('.yao-tab-content').forEach(function(content){
        content.classList.toggle('active', content.id === 'tab-' + tabName);
    });
    refreshYaoPanel();
}

function refreshYaoPanel(){
    var activeTab = document.querySelector('.yao-tab.active');
    if(!activeTab) return;
    var tab = activeTab.dataset.tab;
    if(tab === 'hex'){
        refreshYao();
    } else if(tab === 'history'){
        refreshHistoryChain();
    } else if(tab === 'scene'){
        refreshSceneOverview();
    } else if(tab === 'artifact'){
        // P2 合并重构：应物状态 + 六态 合并为统一面板
        if(typeof refreshArtifactPanel === 'function'){
            refreshArtifactPanel();
        }
    } else if(tab === 'celestial'){
        refreshCelestial();  // v1.0 新增
    } else if(tab === 'world'){
        refreshWorldLine();  // v2.1 新增：世界线页签
        // 根据当前子面板刷新对应内容
        var activeSub = document.querySelector('.world-sub-tab.active');
        if(activeSub){
            var sub = activeSub.dataset.sub;
            if(sub === 'heartbeat') refreshWorldHeartbeat();
            else if(sub === 'synthesis') refreshWorldSynthesis();
        }
    } else if(tab === 'field'){
        refreshFieldPanel();  // 4-1: 观法场域页签
    } else if(tab === 'npc'){
        refreshNpcPanel();  // ACT-F: NPC 位置/关系页签（实现位于 js/observatory/npc-panel.js）
    } else if(tab === 'viewpoint'){
        refreshViewpointCompare();  // TD-OBS-P1: 视角对比页签（实现位于 js/observatory/viewpoint.js）
    } else if(tab === 'recall'){
        refreshRecallPanel();  // TD-OBS-P2: 召回链路页签（实现位于 js/observatory/recall-panel.js）
    } else if(tab === 'sentinel'){
        refreshSentinelPanel();  // TD-OBS-P2: 哨点页签（实现位于 js/observatory/sentinel-panel.js）
    }
}

async function refreshSceneOverview(){
    var sid = getCurrentSaveId();
    var gid = G('gameId');
    if(!sid || !gid){
        $('sceneOverview').innerHTML = '<div class="empty-state" style="padding:10px;">请先选择存档</div>';
        return;
    }
    try{
        var sr = await api('GET', '/user/saves/' + sid);
        var currentSceneId = '';
        var gameTime = {};
        if(sr.data.success){
            var ws = sr.data.data.worldState || sr.data.data.data?.worldState || {};
            currentSceneId = ws.currentLocation || '';
            gameTime = ws.gameTime || {};
        }

        var sceneName = currentSceneId;
        var sceneDesc = '';
        try{
            var sceneR = await api('GET', '/games/' + gid + '/scenes');
            if(sceneR.data.success){
                var scenes = sceneR.data.data || [];
                var currentScene = scenes.find(function(s){
                    return (s.sceneId || s._id) === currentSceneId;
                });
                if(currentScene){
                    sceneName = currentScene.sceneName || currentScene.name || currentSceneId;
                    sceneDesc = currentScene.description || '';
                }
            }
        }catch(e){ /* ignore */ }

        var timeStr = gameTime.year ? (gameTime.year + '年' + (gameTime.month||1) + '月' + (gameTime.day||1) + '日') : '--';
        var overviewHtml = '';
        overviewHtml += '<div class="scene-info-row"><span class="scene-info-label">场景名</span><span class="scene-info-value">' + escapeHtml(sceneName) + '</span></div>';
        overviewHtml += '<div class="scene-info-row"><span class="scene-info-label">场景ID</span><span class="scene-info-value" style="font-size:10px;">' + escapeHtml(currentSceneId) + '</span></div>';
        overviewHtml += '<div class="scene-info-row"><span class="scene-info-label">世界时间</span><span class="scene-info-value">' + timeStr + '</span></div>';
        if(sceneDesc){
            overviewHtml += '<div class="scene-info-row" style="flex-direction:column;align-items:flex-start;gap:4px;"><span class="scene-info-label">描述</span><span style="color:#aaa;font-size:11px;line-height:1.4;">' + escapeHtml(sceneDesc) + '</span></div>';
        }
        $('sceneOverview').innerHTML = overviewHtml;

        try{
            // 后端 /characters 已支持 sceneId 过滤，直接传 saveId + sceneId
            var charR = await api('GET', '/characters?gameId=' + gid + '&saveId=' + sid + '&sceneId=' + encodeURIComponent(currentSceneId));
            if(charR.data.success){
                var sceneChars = charR.data.data || [];
                var countSpan = $('sceneCharCount');
                if(countSpan) countSpan.textContent = '(' + sceneChars.length + ')';
                if(sceneChars.length === 0){
                    $('sceneCharacterList').innerHTML = '<div class="empty-state" style="padding:10px;font-size:11px;">当前场景暂无角色</div>';
                } else {
                    $('sceneCharacterList').innerHTML = sceneChars.map(function(c){
                        var isPlayer = c.isPlayer;
                        var loc = c.currentLocation || '--';
                        return '<div class="scene-char-item ' + (isPlayer ? 'player' : '') + '">' +
                            '<span class="char-name">' + escapeHtml(c.name || '未命名') + '</span>' +
                            '<span class="char-tag ' + (isPlayer ? '' : 'npc') + '">' + (isPlayer ? '★ 我' : '他') + '</span>' +
                            '<span style="color:#666;font-size:10px;margin-left:auto;">' + escapeHtml(loc.split('/').pop() || loc) + '</span>' +
                        '</div>';
                    }).join('');
                }
            }
        }catch(e){
            $('sceneCharacterList').innerHTML = '<div class="empty-state" style="padding:10px;">加载角色失败: ' + e.message + '</div>';
        }

        $('sceneState').innerHTML = '<div class="scene-info-row"><span class="scene-info-label">状态</span><span class="scene-info-value">正常</span></div>';
    }catch(e){
        log('error', '刷新场景概览失败: ' + e.message);
        $('sceneOverview').innerHTML = '<div class="empty-state" style="padding:10px;">加载失败</div>';
    }
}

/**
 * P2 合并重构：应物·六态统一面板入口
 * 由 switchYaoTab('artifact') 调用，统一加载左侧列表与右侧详情
 */
async function refreshArtifactPanel(){
    var sid = getCurrentSaveId();
    var gid = G('gameId');
    if(!sid || !gid){
        var detail = $('artifactMergeDetail');
        if(detail) detail.innerHTML = '<div class="empty-state" style="padding:40px 20px;">请先选择存档</div>';
        return;
    }
    if(typeof loadArtifacts === 'function'){
        await loadArtifacts();
    }
}

// ═══════════════════════════════════════════════════════════
// v1.0 新增：天象标签页数据加载
// ═══════════════════════════════════════════════════════════

async function refreshCelestial(){
    var sid = getCurrentSaveId();
    var gid = G('gameId');
    if(!sid || !gid){
        $('celestialComposite').innerHTML = '<div class="empty-state">请先选择存档</div>';
        return;
    }
    try{
        // 1. 获取当前天象（优先从 worldState.celestial 缓存）
        var sr = await api('GET', '/user/saves/' + sid);
        var celestial = null;
        if(sr.data.success){
            var ws = sr.data.data.worldState || sr.data.data.data?.worldState || {};
            celestial = ws.celestial;
        }

        // 2. 若缓存缺失，通过场景 moment API 实时推导
        if(!celestial && ws.currentLocation){
            try{
                var mr = await api('GET', '/scenes/' + encodeURIComponent(ws.currentLocation) + '/moment?gameId=' + gid + '&saveId=' + sid);
                if(mr.data.success){
                    celestial = mr.data.data.celestial;
                }
            }catch(me){
                log('warn', 'moment API 推导天象失败: ' + me.message);
            }
        }

        if(!celestial){
            $('celestialComposite').innerHTML = '<div class="empty-state">暂无天象数据</div>';
            return;
        }

        // 3. 渲染合成主卦
        var c = celestial.composite || {};
        var l = celestial.layers || {};
        var q = celestial.qiField || {};
        var compositeHtml = '<div style="display:flex;align-items:center;gap:12px;margin-bottom:8px;">' +
            '<span style="font-size:24px;">☯</span>' +
            '<div>' +
                '<div style="font-size:16px;font-weight:600;color:#d4a574;">' + escapeHtml(c.hexagram || '未知') + '</div>' +
                '<div style="font-size:11px;color:#888;">' + escapeHtml(c.element || '') + '气 · ' + escapeHtml(c.trigram || '') + '</div>' +
            '</div>' +
        '</div>';
        if(c.description){
            compositeHtml += '<div style="font-size:12px;color:#aaa;line-height:1.4;">' + escapeHtml(c.description) + '</div>';
        }
        $('celestialComposite').innerHTML = compositeHtml;

        // 4. 渲染五层分解
        // ★D-8 义③（2026-09-30 已批：**不改名**）：`年象/月象/日象/辰象` 是玩家可见文案，名字一字不动。
        //   ★本表的**权威根 = 天象唯一权威对象**（`docs/会典/66-世界数据治理层/04-天象与世界状态治理.md:179`），
        //     后端实现 = `backend/services/celestialEngine.js`（年象 :373 / 月象 :399 / 日象 :440 / 辰象 :419，
        //     产物 `layers:{year,month,day,hour}` 见 :658-666）。
        //   ★本表 = **客户端镜像·非权威**（浏览器不能 require 后端）：天象层增删时**本处与 `_renderWorldCelestialLayers` 内那份须同改**。
        var layersHtml = '';
        var layerNames = {
            year: '年象', month: '月象', day: '日象', hour: '辰象'
        };
        for(var key in layerNames){
            var layer = l[key];
            if(!layer) continue;
            var layerLine = '';
            if(key === 'year') layerLine = escapeHtml(layer.season || '') + '令 · ' + escapeHtml(layer.hex || '') + '卦';
            else if(key === 'month') layerLine = escapeHtml(layer.phase || '') + ' · ' + escapeHtml(layer.hex || '') + '卦';
            else if(key === 'day') layerLine = escapeHtml(layer.weather || '') + ' · ' + escapeHtml(layer.hex || '') + '卦';
            else if(key === 'hour') layerLine = escapeHtml(layer.branch || '') + '时 · ' + escapeHtml(layer.hex || '') + '卦';
            layersHtml += '<div class="celestial-layer-item">' +
                '<span class="celestial-layer-name">' + layerNames[key] + '</span>' +
                '<span class="celestial-layer-value">' + layerLine + '</span>' +
            '</div>';
        }
        $('celestialLayers').innerHTML = layersHtml || '<div class="empty-state">暂无分层数据</div>';

        // 5. 渲染气场参数
        var qiHtml = '';
        var qiLabels = { temperature: '温度', humidity: '湿度', light: '光照', sound: '音量', danger: '危险', space: '空间' };
        for(var qk in qiLabels){
            var qv = q[qk];
            if(qv === undefined || qv === null) continue;
            var qvDisplay = qk === 'space' ? escapeHtml(String(qv)) : escapeHtml(String(Math.round(qv)));
            var qvUnit = qk === 'temperature' ? '℃' : qk === 'space' ? '' : '%';
            qiHtml += '<div class="qi-field-item">' +
                '<span class="qi-field-label">' + qiLabels[qk] + '</span>' +
                '<span class="qi-field-value">' + qvDisplay + qvUnit + '</span>' +
            '</div>';
        }
        $('celestialQiField').innerHTML = qiHtml || '<div class="empty-state">暂无气场数据</div>';

        // 6. 天象变化记录（查询最近3条 celestial_change）
        try{
            var cr = await api('GET', '/games/' + gid + '/chronicle/v2/beads?saveId=' + sid + '&eventType=celestial_change&limit=3');
            if(cr.data.success && cr.data.data.beads.length > 0){
                var changesHtml = '';
                cr.data.data.beads.forEach(function(b){
                    var ch = b.celestial?.change;
                    var weather = b.celestial?.layers?.day?.weather;
                    if(ch){
                        changesHtml += '<div class="celestial-change-item">' +
                            '<span class="celestial-change-time">' + (b.spacetime?.hour || '?') + '时</span>' +
                            '<span class="celestial-change-arrow">' + escapeHtml(ch.previousHex || '无') + ' → ' + escapeHtml(ch.currentHex || '无') + '</span>' +
                            (weather ? '<span class="celestial-change-weather">' + escapeHtml(weather) + '</span>' : '') +
                        '</div>';
                    }
                });
                $('celestialTimeline').innerHTML = changesHtml;
            } else {
                $('celestialTimeline').innerHTML = '<div class="empty-state">暂无天象变化记录</div>';
            }
        }catch(ce){
            $('celestialTimeline').innerHTML = '<div class="empty-state">加载失败</div>';
        }

        // 6.5 TD-P7C-2：选中凝练珠子的场域卦象四层（fieldHexagram 仅存在于 layer≥2 凝练珠子，空时优雅降级）
        var fh = (typeof selectedBead !== 'undefined' && selectedBead && selectedBead.yaoProfile) ? selectedBead.yaoProfile.fieldHexagram : null;
        if(fh){
            var fhLayers = [];
            if(fh.temporal && fh.temporal.name)   fhLayers.push(['天时上卦', fh.temporal.name]);
            if(fh.spatial && fh.spatial.name)     fhLayers.push(['地利下卦', fh.spatial.name]);
            if(fh.celestial && fh.celestial.name) fhLayers.push(['天象卦', fh.celestial.name]);
            if(fh.composite && fh.composite.name) fhLayers.push(['合成场域卦', fh.composite.name]);
            if(fhLayers.length){
                var fhHtml = '<div style="margin-top:10px;border-top:1px dashed rgba(212,165,116,0.3);padding-top:8px;">' +
                    '<div style="font-size:11px;color:#888;margin-bottom:6px;">选中珠子的场域卦象（凝练珠四层）</div>';
                fhLayers.forEach(function(pair){
                    fhHtml += '<div class="celestial-layer-item"><span class="celestial-layer-name">' + pair[0] + '</span>' +
                        '<span class="celestial-layer-value">' + escapeHtml(pair[1]) + '</span></div>';
                });
                fhHtml += '</div>';
                $('celestialLayers').innerHTML += fhHtml;
            }
        }

        // 7. 命星共振（若当前有选中角色）
        var selectedCharId = (typeof G === 'function') ? G('characterId') : null;
        if(selectedCharId && celestial.resonance){
            renderResonance({ resonance: celestial.resonance }, 'celestial');
            $('celestialResonanceSection').style.display = 'block';
        } else {
            $('celestialResonanceSection').style.display = 'none';
        }
    }catch(e){
        log('error', '刷新天象面板失败: ' + e.message);
        $('celestialComposite').innerHTML = '<div class="empty-state">加载失败</div>';
    }
}


// ═══════════════════════════════════════════════════════════
//  v2.1 新增：世界线页签渲染
// ═══════════════════════════════════════════════════════════

async function refreshWorldLine(){
    var sid = getCurrentSaveId();
    var gid = G('gameId');
    if(!sid || !gid){
        $('worldCelestialComposite').innerHTML = '<div class="empty-state">请先选择存档</div>';
        return;
    }
    try{
        // 1. 获取当前游戏时间
        var sr = await api('GET', '/user/saves/' + sid);
        var gameTime = { year: 1, month: 1, day: 1, hour: 0 };
        if(sr.data.success){
            var ws = sr.data.data.worldState || sr.data.data.data?.worldState || {};
            gameTime = ws.gameTime || gameTime;
        }

        // 2. 查询世界六维上下文
        var wr = await api('GET', '/games/' + gid + '/chronicle/v2/context/world?saveId=' + sid
            + '&currentYear=' + gameTime.year + '&currentMonth=' + gameTime.month
            + '&currentDay=' + gameTime.day + '&currentHour=' + gameTime.hour);

        if(!wr.data.success || !wr.data.data){
            throw new Error('世界上下文查询失败');
        }

        var ctx = wr.data.data;

        // 3. 渲染当前天象（从 celestial.current）
        _renderWorldCelestialComposite(ctx.celestial);

        // 4. 渲染五层推导
        _renderWorldCelestialLayers(ctx.celestial);

        // 5. 渲染年度大势（trends）
        _renderWorldTrends(ctx.trends);

        // 6. 渲染天象变迁链
        _renderWorldCelestialHistory(ctx.celestial);

        // 7. 渲染天地纪事（世界时间轴）
        _renderWorldTimeline(ctx);

    }catch(e){
        log('error', '刷新世界线面板失败: ' + e.message);
        $('worldCelestialComposite').innerHTML = '<div class="empty-state">加载失败</div>';
    }
}

function _renderWorldCelestialComposite(celestial){
    var current = celestial?.current;
    if(!current){
        $('worldCelestialComposite').innerHTML = '<div class="empty-state">暂无天象数据</div>';
        return;
    }
    var c = current.composite || {};
    var html = '<div style="display:flex;align-items:center;gap:12px;margin-bottom:8px;">' +
        '<span style="font-size:24px;">☯</span>' +
        '<div>' +
            '<div style="font-size:16px;font-weight:600;color:#d4a574;">' + escapeHtml(c.hexagram || '未知') + '</div>' +
            '<div style="font-size:11px;color:#888;">' + escapeHtml(c.element || '') + '气 · ' + escapeHtml(c.trigram || '') + '</div>' +
        '</div>' +
    '</div>';
    if(c.description){
        html += '<div style="font-size:12px;color:#aaa;line-height:1.4;">' + escapeHtml(c.description) + '</div>';
    }
    $('worldCelestialComposite').innerHTML = html;
}

function _renderWorldCelestialLayers(celestial){
    var layers = celestial?.current?.layers || {};
    // ★D-8 义③（同 `renderCelestial` 那份·★不改名）：`年象/月象/日象/辰象` 一字不动；本表 = 客户端镜像·非权威，
    //   权威根 = 天象唯一权威对象（会典 66-04:179）→ 实现 `backend/services/celestialEngine.js:658-666`。
    //   ★与 :931 那份是**同一件的两份**（非"改名"问题·属"换来源"面·候裁未批 ⇒ 本次不动结构）。
    var layerNames = { year: '年象', month: '月象', day: '日象', hour: '辰象' };
    var html = '';
    for(var key in layerNames){
        var layer = layers[key];
        if(!layer) continue;
        var layerLine = '';
        if(key === 'year') layerLine = escapeHtml(layer.season || '') + '令 · ' + escapeHtml(layer.hex || '') + '卦';
        else if(key === 'month') layerLine = escapeHtml(layer.phase || '') + ' · ' + escapeHtml(layer.hex || '') + '卦';
        else if(key === 'day') layerLine = escapeHtml(layer.weather || '') + ' · ' + escapeHtml(layer.hex || '') + '卦';
        else if(key === 'hour') layerLine = escapeHtml(layer.branch || '') + '时 · ' + escapeHtml(layer.hex || '') + '卦';
        html += '<div class="celestial-layer-item">' +
            '<span class="celestial-layer-name">' + layerNames[key] + '</span>' +
            '<span class="celestial-layer-value">' + layerLine + '</span>' +
        '</div>';
    }
    $('worldCelestialLayers').innerHTML = html || '<div class="empty-state">暂无分层数据</div>';
}

function _renderWorldTrends(trends){
    if(!trends || trends.dominantHexagram === '未知'){
        $('worldTrends').innerHTML = '<div class="empty-state">暂无趋势数据</div>';
        return;
    }
    var html = '<div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:10px;">';
    // 主导卦象
    html += '<div style="flex:1;min-width:100px;background:rgba(212,165,116,0.08);border:1px solid rgba(212,165,116,0.2);border-radius:6px;padding:8px;text-align:center;">' +
        '<div style="font-size:10px;color:#888;margin-bottom:2px;">主导卦象</div>' +
        '<div style="font-size:14px;font-weight:600;color:#d4a574;">' + escapeHtml(trends.dominantHexagram) + '</div>' +
    '</div>';
    // 主导元素
    html += '<div style="flex:1;min-width:100px;background:rgba(139,195,247,0.08);border:1px solid rgba(139,195,247,0.2);border-radius:6px;padding:8px;text-align:center;">' +
        '<div style="font-size:10px;color:#888;margin-bottom:2px;">主导元素</div>' +
        '<div style="font-size:14px;font-weight:600;color:#8bc3f7;">' + escapeHtml(trends.dominantElement) + '</div>' +
    '</div>';
    // 主导天气
    html += '<div style="flex:1;min-width:100px;background:rgba(167,138,250,0.08);border:1px solid rgba(167,138,250,0.2);border-radius:6px;padding:8px;text-align:center;">' +
        '<div style="font-size:10px;color:#888;margin-bottom:2px;">主导天气</div>' +
        '<div style="font-size:14px;font-weight:600;color:#a78afa;">' + escapeHtml(trends.dominantWeather) + '</div>' +
    '</div>';
    html += '</div>';
    // 年度统计
    html += '<div style="display:flex;gap:8px;flex-wrap:wrap;font-size:11px;color:#888;">';
    html += '<span>📊 总事件 ' + (trends.totalEvents || 0) + '</span>';
    html += '<span>⚡ 天象异动 ' + (trends.celestialChanges || 0) + '</span>';
    html += '<span>🔃 势力更迭 ' + (trends.factionChanges || 0) + '</span>';
    html += '</div>';
    $('worldTrends').innerHTML = html;
}

function _renderWorldCelestialHistory(celestial){
    var history = celestial?.history || [];
    if(history.length === 0){
        $('worldCelestialHistory').innerHTML = '<div class="empty-state">暂无天象变迁记录</div>';
        return;
    }
    var html = '';
    history.forEach(function(h){
        var st = h.spacetime || {};
        var timeStr = st.year + '-' + st.month + '-' + st.day + ' ' + (st.hour || '') + '时';
        var hex = h.celestial?.composite?.hexagram || '异变';
        html += '<div class="celestial-change-item">' +
            '<span class="celestial-change-time">' + timeStr + '</span>' +
            '<span class="celestial-change-arrow">' + escapeHtml(hex) + '</span>' +
            '<span style="font-size:11px;color:#aaa;">' + escapeHtml(h.summary || '') + '</span>' +
        '</div>';
    });
    $('worldCelestialHistory').innerHTML = html;
}

function _renderWorldTimeline(ctx){
    var entries = [];
    // immediate (L1)
    if(ctx.immediate?.data){
        ctx.immediate.data.forEach(function(b){
            entries.push({
                layer: 'L1',
                time: _formatSpacetime(b.spacetime),
                summary: b.summary || '',
                eventType: b.eventType || 'world_event',
                impact: b.experienceMeta?.impactScore || 0
            });
        });
    }
    // recentDays (L2)
    if(ctx.recentDays?.data){
        ctx.recentDays.data.forEach(function(b){
            entries.push({
                layer: 'L2',
                time: _formatSpacetime(b.spacetime),
                summary: b.summary || '',
                eventType: b.eventType || 'day_summary',
                impact: 0.3
            });
        });
    }
    // monthLog (L3)
    if(ctx.monthLog?.data){
        ctx.monthLog.data.forEach(function(b){
            entries.push({
                layer: 'L3',
                time: _formatSpacetime(b.spacetime),
                summary: b.summary || '',
                eventType: b.eventType || 'month_log',
                impact: 0.5
            });
        });
    }
    // yearLog (L4)
    if(ctx.yearLog?.data){
        ctx.yearLog.data.forEach(function(b){
            entries.push({
                layer: 'L4',
                time: _formatSpacetime(b.spacetime),
                summary: b.summary || '',
                eventType: b.eventType || 'year_log',
                impact: 0.7
            });
        });
    }
    // essence (高impact)
    if(ctx.essence?.data){
        ctx.essence.data.forEach(function(b){
            entries.push({
                layer: 'ES',
                time: _formatSpacetime(b.spacetime),
                summary: b.summary || '',
                eventType: b.eventType || 'essence',
                impact: b.experienceMeta?.impactScore || 0.8
            });
        });
    }

    if(entries.length === 0){
        $('worldTimeline').innerHTML = '<div class="empty-state">暂无世界事件</div>';
        return;
    }

    // 按时间倒序
    entries.sort(function(a, b){ return b.time.localeCompare(a.time); });

    var html = '';
    entries.slice(0, 15).forEach(function(e){
        var typeColors = {
            celestial_change: '#e74c3c',
            event_trigger: '#3498db',
            faction_change: '#9b59b6',
            disaster: '#e67e22',
            catastrophe: '#c0392b',
            world_event: '#888'
        };
        var color = typeColors[e.eventType] || '#888';
        var typeEmoji = e.eventType === 'celestial_change' ? '⚡' :
                        e.eventType === 'faction_change' ? '🔃' :
                        e.eventType === 'disaster' ? '🔥' :
                        e.eventType === 'catastrophe' ? '💀' : '📌';
        var opacity = 0.3 + Math.min(e.impact, 1.0) * 0.7;
        html += '<div class="world-timeline-item" style="opacity:' + opacity.toFixed(2) + ';">' +
            '<span class="world-timeline-marker" style="background:' + color + ';">' + typeEmoji + '</span>' +
            '<span class="world-timeline-layer">' + e.layer + '</span>' +
            '<span class="world-timeline-time">' + e.time + '</span>' +
            '<span class="world-timeline-text">' + escapeHtml(e.summary) + '</span>' +
        '</div>';
    });

    $('worldTimeline').innerHTML = html;
}

function _formatSpacetime(st){
    if(!st) return '--';
    return (st.year || '') + '-' + (st.month || '') + '-' + (st.day || '') +
        (st.hour !== undefined ? ' ' + st.hour + '时' : '');
}

// ═══════════════════════════════════════════
// 4-1 / 4-2 / 4-3: 观测台能力补齐
// ═══════════════════════════════════════════

/** 切换世界线子面板 */
function switchWorldSubTab(subName){
    document.querySelectorAll('.world-sub-tab').forEach(function(tab){
        tab.classList.toggle('active', tab.dataset.sub === subName);
    });
    document.querySelectorAll('.world-sub-content').forEach(function(content){
        content.classList.toggle('active', content.id === 'world-sub-' + subName);
    });
    if(subName === 'overview') refreshWorldLine();
    else if(subName === 'heartbeat') refreshWorldHeartbeat();
    else if(subName === 'synthesis') refreshWorldSynthesis();
}

/** 4-1: 刷新观法场域面板 */
async function refreshFieldPanel(){
    var sid = getCurrentSaveId();
    var gid = G('gameId');
    if(!sid || !gid){
        $('fieldPlayerHex').innerHTML = '<div class="hexagram-name">--</div><div class="hexagram-sub">请先选择存档</div>';
        $('fieldPlayerYao').innerHTML = '';
        $('fieldSceneRadar').innerHTML = '<div class="empty-state" style="padding:10px;">请先选择存档</div>';
        $('fieldNpcList').innerHTML = '<div class="empty-state" style="padding:10px;">请先选择存档</div>';
        $('fieldCelestialMoment').innerHTML = '<div class="empty-state" style="padding:10px;">请先选择存档</div>';
        return;
    }
    // 无选中珠子时显示空状态
    if(!selectedBead){
        $('fieldPlayerHex').innerHTML = '<div class="hexagram-name">--</div><div class="hexagram-sub">在珠串列表中选中一颗珠子以加载场域</div>';
        $('fieldPlayerYao').innerHTML = '';
        $('fieldSceneRadar').innerHTML = '<div class="empty-state" style="padding:10px;">选择珠子后查看场景场域</div>';
        $('fieldNpcList').innerHTML = '<div class="empty-state" style="padding:10px;">选择珠子后查看NPC场域</div>';
        $('fieldCelestialMoment').innerHTML = '<div class="empty-state" style="padding:10px;">选择珠子后查看时辰天象</div>';
        $('fieldDegradedSection').style.display = 'none';
        return;
    }

    try{
        var sceneId = selectedBead.spacetime?.sceneId || selectedBead.sceneId || '';
        var npcId = selectedBead.characterId || selectedBead.npcId || '';
        if(!sceneId){
            $('fieldSceneRadar').innerHTML = '<div class="empty-state" style="padding:10px;">当前珠子无场景信息</div>';
        }
        var ep = '/games/' + gid + '/observation-field?saveId=' + encodeURIComponent(sid);
        if(sceneId) ep += '&sceneId=' + encodeURIComponent(sceneId);
        if(npcId) ep += '&npcId=' + encodeURIComponent(npcId);
        ep += '&includeMoment=1';

        var r = await api('GET', ep);
        if(!r.data.success || !r.data.data){
            throw new Error(r.data.message || '场域查询失败');
        }
        var d = r.data.data;

        // 降级提示
        if(d._meta && d._meta.degraded){
            $('fieldDegradedSection').style.display = 'block';
            $('fieldDegradedMsg').textContent = d._meta.reason || '数据已降级';
        } else {
            $('fieldDegradedSection').style.display = 'none';
        }

        // 玩家卦象
        var ph = d.playerHexagram;
        if(ph){
            $('fieldPlayerHex').innerHTML = '<div class="hexagram-name">' + escapeHtml(ph.name || '--') + '</div>' +
                '<div class="hexagram-sub">' + escapeHtml(ph.symbol || '') + ' · 先天:' + (ph.primordialNumber || '--') + '</div>';
            // 渲染六爻（若提供）
            if(ph.yaoArray && Array.isArray(ph.yaoArray) && ph.yaoArray.length === 6){
                var yaoHtml = '';
                var lineLabels = ['上爻', '五爻', '四爻', '三爻', '二爻', '初爻'];
                for(var i = 5; i >= 0; i--){
                    var isYang = ph.yaoArray[i] === 1;
                    yaoHtml += '<div class="yao-line" data-label="' + lineLabels[5-i] + '">' +
                        (isYang ? '<div class="yao-yang"></div>' : '<div class="yao-yin"></div>') +
                        '</div>';
                }
                $('fieldPlayerYao').innerHTML = yaoHtml;
            } else {
                $('fieldPlayerYao').innerHTML = '';
            }
        } else {
            $('fieldPlayerHex').innerHTML = '<div class="hexagram-name">--</div><div class="hexagram-sub">无玩家卦象数据</div>';
            $('fieldPlayerYao').innerHTML = '';
        }

        // 场景场域
        var sf = d.sceneField;
        if(sf){
            var sfHtml = '';
            if(sf.name) sfHtml += '<div class="field-radar-item"><span class="field-radar-label">场域名</span><span class="field-radar-value">' + escapeHtml(sf.name) + '</span></div>';
            if(sf.hexagram) sfHtml += '<div class="field-radar-item"><span class="field-radar-label">合成卦</span><span class="field-radar-value">' + escapeHtml(sf.hexagram) + '</span></div>';
            if(sf.element) sfHtml += '<div class="field-radar-item"><span class="field-radar-label">主导气</span><span class="field-radar-value">' + escapeHtml(sf.element) + '</span></div>';
            if(sf.resonanceScore !== undefined) sfHtml += '<div class="field-radar-item"><span class="field-radar-label">共振度</span><span class="field-radar-value">' + (typeof sf.resonanceScore === 'number' ? sf.resonanceScore.toFixed(2) : sf.resonanceScore) + '</span></div>';
            if(sf.description) sfHtml += '<div style="margin-top:8px;font-size:11px;color:#aaa;line-height:1.4;">' + escapeHtml(sf.description) + '</div>';
            if(!sfHtml) sfHtml = '<div class="empty-state" style="padding:10px;">场景场域数据为空</div>';
            $('fieldSceneRadar').innerHTML = sfHtml;
        } else {
            $('fieldSceneRadar').innerHTML = '<div class="empty-state" style="padding:10px;">无场景场域数据</div>';
        }

        // NPC场域
        var nf = d.npcField;
        if(nf){
            var nfHtml = '<div class="field-npc-item">' +
                '<span class="field-npc-name">' + escapeHtml(nf.npcName || '未知NPC') + '</span>' +
                '<span class="field-npc-tag">' + escapeHtml(nf.relation || '缘相') + '</span>' +
                '</div>';
            if(nf.hexagram) nfHtml += '<div class="field-radar-item"><span class="field-radar-label">缘相卦</span><span class="field-radar-value">' + escapeHtml(nf.hexagram) + '</span></div>';
            if(nf.resonanceScore !== undefined) nfHtml += '<div class="field-radar-item"><span class="field-radar-label">缘相度</span><span class="field-radar-value">' + (typeof nf.resonanceScore === 'number' ? nf.resonanceScore.toFixed(2) : nf.resonanceScore) + '</span></div>';
            if(nf.description) nfHtml += '<div style="margin-top:8px;font-size:11px;color:#aaa;line-height:1.4;">' + escapeHtml(nf.description) + '</div>';
            $('fieldNpcList').innerHTML = nfHtml;
        } else {
            $('fieldNpcList').innerHTML = '<div class="empty-state" style="padding:10px;">无NPC场域数据（未提供NPC或该场景无NPC）</div>';
        }

        // 时辰天象
        var cm = d.celestialMoment;
        if(cm && cm.momentHexagram){
            var m = cm.momentHexagram;
            $('fieldCelestialMoment').innerHTML = '<div style="display:flex;align-items:center;gap:12px;margin-bottom:8px;">' +
                '<span style="font-size:20px;">☯</span>' +
                '<div>' +
                    '<div style="font-size:14px;font-weight:600;color:#d4a574;">' + escapeHtml(m.name || '未知') + '</div>' +
                    '<div style="font-size:10px;color:#888;">' + escapeHtml(m.symbol || '') + ' · 先天:' + (m.primordialNumber || '--') + '</div>' +
                '</div>' +
            '</div>' +
            '<div style="font-size:11px;color:#aaa;">上卦:' + escapeHtml(m.upperTrigram || '--') + ' · 下卦:' + escapeHtml(m.lowerTrigram || '--') + '</div>';
        } else {
            $('fieldCelestialMoment').innerHTML = '<div class="empty-state" style="padding:10px;">无时辰天象数据</div>';
        }

    } catch(e){
        log('error', '刷新场域面板失败: ' + e.message);
        $('fieldSceneRadar').innerHTML = '<div class="empty-state" style="padding:10px;">加载失败: ' + escapeHtml(e.message) + '</div>';
        $('fieldNpcList').innerHTML = '<div class="empty-state" style="padding:10px;">加载失败</div>';
        $('fieldCelestialMoment').innerHTML = '<div class="empty-state" style="padding:10px;">加载失败</div>';
    }
}

/** 4-2: 刷新世界心跳面板 */
async function refreshWorldHeartbeat(){
    var sid = getCurrentSaveId();
    var gid = G('gameId');
    if(!sid || !gid){
        $('heartbeatEventStream').innerHTML = '<div class="empty-state">请先选择存档</div>';
        $('heartbeatQiTide').innerHTML = '<div class="empty-state">请先选择存档</div>';
        $('heartbeatFaction').innerHTML = '<div class="empty-state">请先选择存档</div>';
        $('heartbeatCatastrophe').innerHTML = '<div class="empty-state">请先选择存档</div>';
        return;
    }
    try{
        var r = await api('GET', '/games/' + gid + '/chronicle/v2/world/heartbeat?saveId=' + encodeURIComponent(sid) + '&limit=20');
        if(!r.data.success || !r.data.data){
            throw new Error(r.data.message || '心跳查询失败');
        }
        var d = r.data.data;

        // 1. 实时事件流
        var events = d.events || d.heartbeatEvents || [];
        if(events.length > 0){
            var evHtml = '';
            // 按时间倒序
            events.sort(function(a,b){ return (b.timestamp || 0) - (a.timestamp || 0); });
            events.forEach(function(ev){
                var t = ev.timestamp ? new Date(ev.timestamp).toLocaleString('zh-CN') : (ev.time || '--');
                var typeClass = ev.type || ev.eventType || 'world_event';
                var summary = ev.summary || ev.description || '无摘要';
                evHtml += '<div class="heartbeat-event-item">' +
                    '<span class="heartbeat-event-time">' + escapeHtml(t) + '</span>' +
                    '<span class="heartbeat-event-type ' + escapeHtml(typeClass) + '">' + escapeHtml(typeClass) + '</span>' +
                    '<span class="heartbeat-event-summary">' + escapeHtml(summary) + '</span>' +
                '</div>';
            });
            $('heartbeatEventStream').innerHTML = evHtml;
        } else {
            $('heartbeatEventStream').innerHTML = '<div class="empty-state">暂无心跳事件</div>';
        }

        // 2. 灵气潮汐（简单波形/柱状图）
        var qi = d.qiTide || d.qiField || {};
        if(qi && (qi.currentConcentration !== undefined || qi.concentrationHistory)){
            var hist = qi.concentrationHistory || [];
            var current = qi.currentConcentration !== undefined ? qi.currentConcentration : (hist.length > 0 ? hist[hist.length-1] : 0);
            var qiHtml = '<div class="heartbeat-qi-bar">' +
                '<span class="heartbeat-qi-label">当前浓度</span>' +
                '<div class="heartbeat-qi-track"><div class="heartbeat-qi-fill ' + (current > 70 ? 'high' : current > 40 ? 'normal' : 'low') + '" style="width:' + Math.min(current,100) + '%;"></div></div>' +
                '<span class="heartbeat-qi-label">' + current.toFixed(1) + '%</span>' +
            '</div>';
            if(hist.length > 0){
                qiHtml += '<div style="display:flex;align-items:flex-end;gap:2px;height:40px;margin-top:8px;">';
                var maxH = Math.max.apply(null, hist);
                if(maxH < 1) maxH = 1;
                hist.slice(-20).forEach(function(v){
                    var h = Math.round((v / maxH) * 36);
                    var cls = v > 70 ? 'high' : v > 40 ? 'normal' : 'low';
                    qiHtml += '<div style="flex:1;height:' + h + 'px;border-radius:2px;background:' +
                        (cls === 'high' ? '#4ade80' : cls === 'normal' ? '#60a5fa' : '#f87171') +
                        ';opacity:0.7;"></div>';
                });
                qiHtml += '</div>';
            }
            $('heartbeatQiTide').innerHTML = qiHtml;
        } else {
            $('heartbeatQiTide').innerHTML = '<div class="empty-state">暂无灵气潮汐数据</div>';
        }

        // 3. 势力变化卡片
        var factions = d.factions || d.factionChanges || [];
        if(factions.length > 0){
            var faHtml = '';
            factions.forEach(function(f){
                faHtml += '<div class="field-radar-item">' +
                    '<span class="field-radar-label">' + escapeHtml(f.factionName || f.name || '未知势力') + '</span>' +
                    '<span class="field-radar-value">' + (f.change > 0 ? '+' : '') + (f.change || 0) + '  ' + escapeHtml(f.trend || '持平') + '</span>' +
                '</div>';
            });
            $('heartbeatFaction').innerHTML = faHtml;
        } else {
            $('heartbeatFaction').innerHTML = '<div class="empty-state">暂无势力变化数据</div>';
        }

        // 4. 天灾预警
        var cata = d.catastrophe || d.catastropheAlert;
        if(cata && (cata.level || cata.severity)){
            var level = cata.level || cata.severity || 'normal';
            var colors = { normal: '#888', warning: '#fbbf24', critical: '#e94560', disaster: '#c0392b' };
            var color = colors[level] || colors.warning;
            $('heartbeatCatastrophe').innerHTML = '<div class="synthesis-card" style="border-left-color:' + color + ';">' +
                '<div class="synthesis-card-title" style="color:' + color + ';">' + escapeHtml(cata.title || '天灾预警') + '</div>' +
                '<div class="synthesis-card-body">' + escapeHtml(cata.description || cata.summary || '暂无详情') + '</div>' +
                '<div style="margin-top:6px;font-size:10px;color:#888;">等级: ' + escapeHtml(level) + ' · 区域: ' + escapeHtml(cata.region || '全域') + '</div>' +
            '</div>';
        } else {
            $('heartbeatCatastrophe').innerHTML = '<div class="empty-state">暂无天灾预警</div>';
        }
    } catch(e){
        log('error', '刷新心跳面板失败: ' + e.message);
        $('heartbeatEventStream').innerHTML = '<div class="empty-state">加载失败: ' + escapeHtml(e.message) + '</div>';
        $('heartbeatQiTide').innerHTML = '<div class="empty-state">加载失败</div>';
        $('heartbeatFaction').innerHTML = '<div class="empty-state">加载失败</div>';
        $('heartbeatCatastrophe').innerHTML = '<div class="empty-state">加载失败</div>';
    }
}

/** 4-3: 刷新天下大势面板 */
async function refreshWorldSynthesis(){
    var sid = getCurrentSaveId();
    var gid = G('gameId');
    if(!sid || !gid){
        $('synthesisSummary').innerHTML = '<div class="empty-state">请先选择存档</div>';
        $('synthesisEventChain').innerHTML = '<div class="empty-state">请先选择存档</div>';
        $('synthesisImpact').innerHTML = '<div class="empty-state">请先选择存档</div>';
        return;
    }
    try{
        var r = await api('GET', '/games/' + gid + '/chronicle/v2/world/synthesis?saveId=' + encodeURIComponent(sid));
        if(!r.data.success || !r.data.data){
            throw new Error(r.data.message || '大势查询失败');
        }
        var d = r.data.data;

        // 1. 天下大势摘要
        var summary = d.summary || d.worldSummary || d.narrative || '';
        var dominant = d.dominantDimension || d.dominant || '无主导维度';
        var method = d.synthesisMethod || d.method || '默认合成';
        if(summary){
            $('synthesisSummary').innerHTML = '<div class="synthesis-card">' +
                '<div class="synthesis-card-title">天下大势</div>' +
                '<div class="synthesis-card-body">' + escapeHtml(summary) + '</div>' +
                '<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;">' +
                '<span style="font-size:10px;color:#888;background:rgba(0,0,0,0.2);padding:2px 6px;border-radius:4px;">主导: ' + escapeHtml(dominant) + '</span>' +
                '<span style="font-size:10px;color:#888;background:rgba(0,0,0,0.2);padding:2px 6px;border-radius:4px;">方法: ' + escapeHtml(method) + '</span>' +
                '</div>' +
            '</div>';
        } else {
            $('synthesisSummary').innerHTML = '<div class="empty-state">暂无天下大势数据</div>';
        }

        // 2. 触发事件链（可展开）
        var chain = d.eventChain || d.chain || d.events || [];
        if(chain.length > 0){
            var chHtml = '';
            chain.forEach(function(item, idx){
                var id = 'synth-chain-' + idx;
                chHtml += '<div class="synthesis-chain-item" onclick="toggleSynthesisChainDetail(\'' + id + '\')">' +
                    '<div style="display:flex;justify-content:space-between;align-items:center;">' +
                    '<span>' + escapeHtml(item.summary || item.title || '未命名事件') + '</span>' +
                    '<span style="font-size:10px;color:#888;">' + (item.time || item.timestamp || '') + '</span>' +
                    '</div>' +
                    '<div class="synthesis-chain-detail" id="' + id + '">' +
                    '<div>类型: ' + escapeHtml(item.type || item.eventType || '未知') + '</div>' +
                    '<div>影响: ' + escapeHtml(item.impact || item.scope || '未评估') + '</div>' +
                    (item.description ? '<div>' + escapeHtml(item.description) + '</div>' : '') +
                    '</div>' +
                '</div>';
            });
            $('synthesisEventChain').innerHTML = chHtml;
        } else {
            $('synthesisEventChain').innerHTML = '<div class="empty-state">暂无触发事件链</div>';
        }

        // 3. 影响范围评估
        var impact = d.impact || d.impactAssessment || d.dimensions || {};
        if(impact && typeof impact === 'object' && Object.keys(impact).length > 0){
            var imHtml = '';
            for(var key in impact){
                var val = impact[key];
                if(val && typeof val === 'object'){
                    imHtml += '<div class="field-radar-item">' +
                        '<span class="field-radar-label">' + escapeHtml(key) + '</span>' +
                        '<span class="field-radar-value">' + escapeHtml(val.score || val.level || val.summary || JSON.stringify(val).slice(0,40)) + '</span>' +
                    '</div>';
                } else {
                    imHtml += '<div class="field-radar-item">' +
                        '<span class="field-radar-label">' + escapeHtml(key) + '</span>' +
                        '<span class="field-radar-value">' + escapeHtml(String(val)) + '</span>' +
                    '</div>';
                }
            }
            $('synthesisImpact').innerHTML = imHtml;
        } else {
            $('synthesisImpact').innerHTML = '<div class="empty-state">暂无影响范围评估</div>';
        }
    } catch(e){
        log('error', '刷新大势面板失败: ' + e.message);
        $('synthesisSummary').innerHTML = '<div class="empty-state">加载失败: ' + escapeHtml(e.message) + '</div>';
        $('synthesisEventChain').innerHTML = '<div class="empty-state">加载失败</div>';
        $('synthesisImpact').innerHTML = '<div class="empty-state">加载失败</div>';
    }
}

/** 展开/收起大势事件链详情 */
function toggleSynthesisChainDetail(id){
    var el = document.getElementById(id);
    if(el) el.classList.toggle('open');
}
