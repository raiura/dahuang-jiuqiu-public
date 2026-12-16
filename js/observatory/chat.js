
async function advanceTime(hours){
    var sid = G('saveId');
    if(!sid){ log('warn', '请先选择存档'); return; }
    log('info', '推进时间: +' + hours + '时辰...');
    try{
        var r = await api('PUT', '/user/saves/' + sid + '/time', {advanceHours: hours});
        if(r.data.success){
            var gt = r.data.data?.gameTime || {};
            log('success', '时间已推进: ' + (gt.year||1)+'年'+(gt.month||1)+'月'+(gt.day||1)+'日 '+(gt.hourName||gt.hour||0)+'时');
            // 自动刷新
            await loadSaveInfo();
            await refreshBeads();
            await refreshYao();
            await loadArtifacts();
        }else{
            log('error', '推进时间失败: ' + (r.data.message || '未知错误'));
        }
    }catch(e){
        log('error', '推进时间异常: ' + e.message);
    }
}

async function moveToScene(){
    var sid = G('saveId');
    var target = $('moveTargetScene').value;
    if(!sid){ log('warn', '请先填写存档ID'); return; }
    if(!target){ log('warn', '请选择目标场景'); return; }
    log('info', '场景移动: → ' + target);
    try{
        var r = await api('POST', '/user/saves/' + sid + '/move', {targetSceneId: target});
        if(r.data.success){
            var ws = r.data.data?.worldState || {};
            log('success', '已移动到: ' + (ws.currentLocation || target));
            // 更新场景选择
            if($('sceneId')) $('sceneId').value = ws.currentLocation || target;
            // 自动刷新
            await loadSaveInfo();
            await refreshBeads();
            await refreshYao();
            await loadArtifacts();
        }else{
            log('error', '场景移动失败: ' + (r.data.message || '未知错误'));
        }
    }catch(e){
        log('error', '场景移动异常: ' + e.message);
    }
}

function onObsModeChange(){
    log('info', '观测模式切换已由多维视角过滤器替代');
    refreshBeads();
}

function insertPreset(name){
    var p = presets[name];
    if(!p) return;
    $('chatInput').value = p.text;
    $('highEmotion').checked = p.emotion;
}

async function loadChatHistory(){
    var sid = G('saveId');
    if(!sid){ log('warn', '请先选择存档'); return; }
    var cid = G('characterId');

    clearChat();
    log('info', '加载对话历史...');

    try{
        var params = 'saveId=' + sid + '&limit=50';
        if(cid) params += '&characterId=' + cid;

        var r = await api('GET', '/dialogue/history?' + params);
        if(!r.data.success){
            log('warn', '对话历史加载失败: ' + (r.data.message || '未知错误'));
            return;
        }

        var history = r.data.data || [];
        if(history.length === 0){
            log('info', '该存档暂无对话历史');
            return;
        }

        // 后端返回按 createdAt 倒序，反转为正序渲染
        history.reverse();

        history.forEach(function(h){
            // 玩家消息
            if(h.userMessage) addChatMessage('player', h.userMessage);

            // NPC 回复：aiResponse 为 [{type, content}] 数组
            var npcReply = '';
            var npcName = '';
            if(Array.isArray(h.aiResponse) && h.aiResponse.length > 0){
                npcReply = h.aiResponse.map(function(p){ return p.content || ''; }).join('\n');
                // 取第一个有名字的发言者
                var named = h.aiResponse.find(function(p){ return p.type && p.type !== '默认描述者'; });
                if(named) npcName = named.type;
            }else if(typeof h.aiResponse === 'string'){
                npcReply = h.aiResponse;
            }

            // 角色名（优先从 aiResponse 提取，其次从 populated characterId）
            if(!npcName && h.characterId && typeof h.characterId === 'object'){
                npcName = h.characterId.name || '';
            }

            if(npcReply){
                var meta = npcName ? '<span class="chat-meta">' + escapeHtml(npcName) + '</span>' : '';
                addChatMessage('npc', npcReply, npcName);
            }
        });

        log('success', '对话历史已加载: ' + history.length + ' 轮');
    }catch(e){
        log('error', '加载对话历史异常: ' + e.message);
    }
}

function clearChat(){
    $('chatArea').innerHTML = '<div class="empty-state">对话已清空</div>';
    currentRound = 0;
    roundMessages = 0;
    updateRoundCounter();
    updateChatAreaScrollHint();
}

function updateRoundCounter(){
    var rc = $('roundCounter');
    if(currentRound > 0){
        rc.innerHTML = '<span class="round-badge">' + currentRound + '</span>';
    } else {
        rc.innerHTML = '';
    }
}

function addChatMessage(sender, text, meta){
    var area = $('chatArea');
    var empty = area.querySelector('.empty-state');
    if(empty) empty.remove();

    var div = document.createElement('div');
    div.className = 'chat-message ' + sender;
    var senderLabel = sender === 'player' ? '玩家' : (sender === 'npc' ? 'NPC' : '系统');
    var metaHtml = meta ? '<div class="chat-meta">' + meta + '</div>' : '';
    div.innerHTML = '<div class="chat-sender">' + senderLabel + '</div><div>' + escapeHtml(text) + '</div>' + metaHtml;
    area.appendChild(div);
    area.scrollTop = area.scrollHeight;
    setTimeout(updateChatAreaScrollHint, 100);
}

function addSystemMessage(text){
    addChatMessage('system', text);
}

function showTyping(){
    var area = $('chatArea');
    var div = document.createElement('div');
    div.className = 'typing-indicator';
    div.id = 'typingIndicator';
    div.innerHTML = '<div class="typing-dot"></div><div class="typing-dot"></div><div class="typing-dot"></div>';
    area.appendChild(div);
    area.scrollTop = area.scrollHeight;
}

function hideTyping(){
    var t = $('typingIndicator');
    if(t) t.remove();
    setTimeout(updateChatAreaScrollHint, 100);
}

async function sendMessage(){
    if(isSending) return;
    var msg = $('chatInput').value.trim();
    if(!msg) return;

    var cid = G('characterId');
    var sid = G('saveId');
    var gid = G('gameId');
    if(!cid || !sid){ log('warn', '请填写角色ID和存档ID'); return; }

    var highEmotion = $('highEmotion').checked;
    var roundMode = parseInt($('roundMode').value) || 1;

    // 单轮模式
    if(roundMode === 1){
        await doSingleDialogue(cid, sid, gid, msg, highEmotion);
    } else {
        // 多轮模式
        await doMultiRound(cid, sid, gid, msg, highEmotion, roundMode);
    }
}

async function doSingleDialogue(cid, sid, gid, msg, highEmotion){
    isSending = true;
    $('sendBtn').disabled = true;
    $('chatInput').value = '';

    addChatMessage('player', msg);
    showTyping();

    try{
        var ai = getAISettings();
        var body = {
            message: msg,
            characterId: cid,
            gameId: gid,
            saveId: sid,
            aiSettings: ai
        };
        log('info', '发送' + (highEmotion ? '高情感' : '普通') + '对话: ' + msg.substring(0, 30));

        var r = await api('POST', '/dialogue', body);
        hideTyping();

        if(r.data.success){
            // 后端返回嵌套结构: r.data.data = {success, data: [{type, content}], commands, message}
            var inner = r.data.data || {};
            var data = inner.data;
            var reply = '';
            if(Array.isArray(data) && data.length > 0){
                reply = data.map(function(p){ return p.content; }).join('\n');
            }else if(data && typeof data === 'object' && data.reply){
                reply = data.reply;
            }else if(typeof data === 'string'){
                reply = data;
            }else if(inner.message && inner.message !== '对话生成成功'){
                reply = inner.message;
            }else{
                reply = '（无回复）';
            }
            var meta = '';
            if(inner.beadCreated) meta += '<span class="bead-indicator bead-ok"></span>珠子已写 ';
            if(inner.yaoTriggered) meta += '<span class="bead-indicator bead-pending"></span>变爻触发';
            addChatMessage('npc', reply, meta || '<span class="bead-indicator bead-ok"></span>对话完成');
            log('success', '对话完成，NPC回复 ' + reply.length + ' 字');

            // 自动刷新存档时间、珠串和变爻
            await loadSaveInfo();
            await refreshBeads();
            await refreshYao();
            await loadArtifacts();  // 刷新应物后天状态

            // Prompt 预览
            if(inner.debug && inner.debug.prompt){
                $('promptPreview').textContent = inner.debug.prompt;
            }

            // TD-OBS-P0-3.3：哨点 verdict 摘要行（P2 全量面板前置）——后端已在 dialogueService 双路径透出 debug.promptAudit
            if(inner.debug && inner.debug.promptAudit){
                var pa = inner.debug.promptAudit;
                // TD-OBS-P2：注入哨点历史（单轮分支）——sentinel-panel.js 面板数据源
                if(typeof sentinelPushAudit === 'function') sentinelPushAudit(sid, pa);
                var verdicts = (pa.sentinels || []).map(function(s){ return s && s.status; });
                var okN = verdicts.filter(function(s){ return s === 'ok'; }).length;
                var warnN = verdicts.filter(function(s){ return s === 'warn'; }).length;
                // TD-OBS-P2 存量缺陷修复：'fail' 是 verdict 非 status（契约暗卫确认）——
                // 原 failN 按 status==='fail' 过滤恒 0；error 珠按 status==='error' 计
                var errorN = verdicts.filter(function(s){ return s === 'error'; }).length;
                var skipN = verdicts.filter(function(s){ return s === 'skipped' || s === 'absent'; }).length;
                var auditLine = '哨点 verdict：ok ' + okN + ' / warn ' + warnN + ' / error ' + errorN +
                    (skipN ? ' / skipped|absent ' + skipN : '') +
                    (pa.verdict ? ' → 总判 ' + pa.verdict : '');
                $('promptPreview').textContent += '\n\n[PromptAudit] ' + auditLine;
            }

            // TD-P7C-3：剧本师模式 debug 面板（在场角色/错卦对/冷层状态；非剧本师模式自动隐藏）
            if(typeof renderScriptwriterPanel === 'function') renderScriptwriterPanel(inner);

            // 如果有变爻，显示提示
            if(inner.yaoTriggered){
                addSystemMessage('✦ 变爻触发：对话产生了爻变，请查看变爻面板');
            }
        } else {
            addChatMessage('system', '对话失败: ' + (r.data.message || '未知错误'));
            log('error', '对话失败: ' + (r.data.message || '未知错误'));
        }
    }catch(e){
        hideTyping();
        addChatMessage('system', '请求异常: ' + e.message);
        log('error', e.message);
    }finally{
        isSending = false;
        $('sendBtn').disabled = false;
    }
}

async function doMultiRound(cid, sid, gid, initialMsg, highEmotion, rounds){
    isSending = true;
    $('sendBtn').disabled = true;
    $('chatInput').value = '';
    currentRound = 0;

    addSystemMessage('═══ 开始 ' + rounds + ' 轮连续对话 ═══');

    var lastReply = initialMsg;
    for(var i = 0; i < rounds; i++){
        currentRound = i + 1;
        updateRoundCounter();

        if(i > 0){
            // 后续轮次用上一轮回复作为输入
            addSystemMessage('─── 第 ' + currentRound + ' 轮 ───');
        }

        // 玩家消息（第一轮用输入，后续轮次用上一轮回复模拟）
        if(i === 0){
            addChatMessage('player', lastReply);
        } else {
            // 模拟玩家对上一轮回复的回应
            addChatMessage('player', '（继续）');
        }

        showTyping();
        try{
            var ai = getAISettings();
            var body = {
                message: lastReply,
                characterId: cid,
                gameId: gid,
                saveId: sid,
                aiSettings: ai,
                continueContext: i > 0
            };
            var r = await api('POST', '/dialogue', body);
            hideTyping();

            if(r.data.success){
                var inner = r.data.data || {};
                var data = inner.data;
                var reply = '';
                if(Array.isArray(data) && data.length > 0){
                    reply = data.map(function(p){ return p.content; }).join('\n');
                }else if(data && typeof data === 'object' && data.reply){
                    reply = data.reply;
                }else if(typeof data === 'string'){
                    reply = data;
                }else if(inner.message && inner.message !== '对话生成成功'){
                    reply = inner.message;
                }else{
                    reply = '（无回复）';
                }
                lastReply = reply;
                var meta = '';
                if(inner.beadCreated) meta += '<span class="bead-indicator bead-ok"></span>珠子 ';
                if(inner.yaoTriggered) meta += '<span class="bead-indicator bead-pending"></span>变爻';
                addChatMessage('npc', reply, meta || '<span class="bead-indicator bead-ok"></span>完成');
                log('success', '第' + currentRound + '轮完成');

                // Prompt 预览
                if(inner.debug && inner.debug.prompt){
                    $('promptPreview').textContent = inner.debug.prompt;
                }

                // TD-OBS-P2：哨点注入（多轮分支——单轮分支在 sendMessage 中）——sentinel-panel.js 面板数据源
                if(inner.debug && inner.debug.promptAudit && typeof sentinelPushAudit === 'function'){
                    sentinelPushAudit(sid, inner.debug.promptAudit);
                }

            // 多轮结束后刷新存档时间
            if(i === rounds - 1){
                await loadSaveInfo();
            }
            } else {
                addChatMessage('system', '第' + currentRound + '轮失败');
                log('error', '第' + currentRound + '轮失败');
                break;
            }
        }catch(e){
            hideTyping();
            addChatMessage('system', '第' + currentRound + '轮异常: ' + e.message);
            log('error', '第' + currentRound + '轮: ' + e.message);
            break;
        }

        // 每轮结束后短暂延迟
        if(i < rounds - 1){
            await new Promise(function(resolve){ setTimeout(resolve, 800); });
        }
    }

    addSystemMessage('═══ ' + rounds + ' 轮对话结束 ═══');
    await refreshBeads();
    await refreshYao();
    await loadArtifacts();
    isSending = false;
    $('sendBtn').disabled = false;
}

function updateChatAreaScrollHint(){
    var area = $('chatArea');
    if(!area) return;
    if(area.scrollHeight > area.clientHeight + 5){
        area.classList.add('has-more');
    } else {
        area.classList.remove('has-more');
    }
}
