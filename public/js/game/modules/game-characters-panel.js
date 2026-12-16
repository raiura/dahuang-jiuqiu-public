/**
 * 角色栏面板模块
 * 从 galgame_framework.html 提取
 * 功能：管理角色栏和角色详情弹窗
 */

(function() {
    'use strict';
    
    let charactersPanelVisible = false;
    let currentGameCharacters = [];
    
    // 获取认证头
    
    // 获取API基础地址
    
    // 初始化角色栏按钮事件
    function initCharactersPanel() {
        const btn = document.getElementById('characters-panel-btn');
        const panel = document.getElementById('characters-panel');
        const closeBtn = document.getElementById('close-characters-panel');
        
        console.log('初始化角色栏:', {btn: !!btn, panel: !!panel, closeBtn: !!closeBtn});
        
        if (btn) {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                console.log('角色栏按钮被点击');
                toggleCharactersPanel();
            });
        }
        
        if (closeBtn) {
            closeBtn.addEventListener('click', () => {
                if (panel) panel.style.display = 'none';
            });
        }
    }
    
    // 切换角色栏显示
    function toggleCharactersPanel() {
        console.log('切换角色栏');
        const panel = document.getElementById('characters-panel');
        if (!panel) {
            console.error('找不到角色栏面板');
            return;
        }
        
        if (panel.style.display === 'none' || !panel.style.display) {
            console.log('显示角色栏');
            refreshCharactersPanel();
            panel.style.display = 'block';
            charactersPanelVisible = true;
        } else {
            console.log('隐藏角色栏');
            panel.style.display = 'none';
            charactersPanelVisible = false;
        }
    }
    
    // 刷新角色栏内容
    async function refreshCharactersPanel() {
        try {
            // 加载角色列表
            const characters = await loadCharactersForPanel();
            renderCharactersList(characters);
        } catch (error) {
            console.error('加载角色失败:', error);
            const container = document.getElementById('characters-list');
            if (container) {
                container.innerHTML = '<p style="color: #ff6b6b; text-align: center; padding: 30px;">加载失败</p>';
            }
        }
    }
    
    // 加载角色列表（v2.0：模板从后端读取，运行时状态从本地读取）
    async function loadCharactersForPanel() {
        const currentWorld = window.currentWorld || {};
        const gameId = currentWorld._id;
        const API_BASE = getAPIBase();

        const url = gameId ? `${API_BASE}/characters?gameId=${gameId}` : `${API_BASE}/characters`;

        const response = await fetch(url, { headers: getAuthHeaders() });
        const result = await response.json();

        if (result.success && result.data) {
            // 保存完整的角色模板数据到全局变量
            window.currentGameCharacters = result.data.map(char => ({
                ...char,
                id: char._id || char.id,
                _id: char._id || char.id
            }));

            // v2.0：从本地存档状态读取运行时 favor/trust/mood
            const saveId = localStorage.getItem('galgame_current_save_id');
            let localStates = {};
            let statesByName = {};
            if (saveId && window.saveStateBridge) {
                try {
                    const key = window.saveStateBridge.getStorageKeys().characterStates(saveId);
                    const data = localStorage.getItem(key);
                    if (data) {
                        localStates = JSON.parse(data);
                        // 构建名称反向映射（章节模板逻辑ID与后端MongoDB ID不匹配时回退）
                        statesByName = Object.values(localStates).reduce((map, state) => {
                            if (state.name) map[state.name] = state;
                            return map;
                        }, {});
                    }
                } catch (e) {
                    console.warn('[CharactersPanel] 读取本地角色状态失败:', e);
                }
            }
            // 后备：从 SessionManager 读取当前角色状态
            const sessionState = window.sessionManager ? window.sessionManager.getCharacterState() : {};
            const currentSessionCharacterId = window.sessionManager ? (window.sessionManager.characterId || window.sessionManager.sessionData?.characterId) : null;
            
            // 检测 sessionState 是否仍是默认值（未经过游戏演化）
            function isDefaultSessionState(state) {
                if (!state) return true;
                if (state._source === 'template_fallback') return true;
                const isHardcodedDefault = state.favor === 50 && state.trust === 50 && state.mood === '平静';
                return isHardcodedDefault && !state._hasBeenModified;
            }
            const sessionIsDefault = isDefaultSessionState(sessionState);

            return result.data.map(char => {
                const cid = char._id || char.id;
                // 先按后端ID查找，找不到按角色名称回退（章节模板逻辑ID与MongoDB ID不匹配）
                let localState = localStates[cid] || statesByName[char.name] || {};

                // v2.2 FIX: 如果 localState 是从模板回退填充的（未经过实际游戏演化），
                // 则忽略它，直接使用 API 返回的最新模板值（避免 settings.html 修改后仍显示旧默认值）
                const isFallbackState = localState._source === 'template_fallback';
                // 额外兜底：如果 localState 恰好是硬编码默认值且没有 _hasBeenModified 标记，
                // 也视为可能是旧的回退值，优先使用 API 模板值
                const isProbablyOldDefault = localState.favor === 50 && localState.trust === 50 && localState.mood === '平静' && !localState._hasBeenModified;
                if (isFallbackState || isProbablyOldDefault) {
                    localState = {};
                }

                // v2.2 FIX: sessionState 只应用于当前正在对话的角色，避免其他角色显示错误的好感度/信任度
                const isCurrentCharacter = cid === currentSessionCharacterId;
                const effectiveSessionState = isCurrentCharacter ? sessionState : null;
                const useInitialState = isCurrentCharacter ? sessionIsDefault : true;

                return {
                    _id: cid,
                    id: cid,
                    name: char.name,
                    color: char.color || char.visual?.color || '#8a6d3b',
                    image: char.image || char.visual?.avatar || '',
                    prompt: char.prompt || char._legacy?.prompt || char.core?.description || '',
                    // 优先级：存档(非回退) > session(仅当前角色且非默认) > 模板初始值 > 兼容字段 > relationship > 默认值
                    favor: localState.favor ?? (useInitialState ? char.initialState?.favor : effectiveSessionState?.favor) ?? char.favor ?? char.relationship?.favor ?? 50,
                    trust: localState.trust ?? (useInitialState ? char.initialState?.trust : effectiveSessionState?.trust) ?? char.trust ?? char.relationship?.trust ?? 50,
                    mood: localState.mood ?? (useInitialState ? char.initialState?.mood : effectiveSessionState?.mood) ?? char.mood ?? char.relationship?.mood ?? '平静',
                    enabled: char.enabled ?? char.activation?.enabled ?? true
                };
            });
        }
        return [];
    }
    
    // 渲染角色列表
    function renderCharactersList(characters) {
        const container = document.getElementById('characters-list');
        if (!container) return;
        
        if (!characters || characters.length === 0) {
            container.innerHTML = '<p style="color: rgba(255,255,255,0.5); text-align: center; padding: 30px;">暂无角色数据</p>';
            return;
        }
        
        let html = '';
        characters.forEach(char => {
            // 根据好感度显示不同颜色
            let favorColor = '#ff6b9d';
            let favorLevel = '陌生';
            if (char.favor >= 80) { favorColor = '#ff1744'; favorLevel = '热恋'; }
            else if (char.favor >= 60) { favorColor = '#ff6b9d'; favorLevel = '友好'; }
            else if (char.favor >= 40) { favorColor = '#ffb347'; favorLevel = '中立'; }
            else if (char.favor >= 20) { favorColor = '#9e9e9e'; favorLevel = '冷淡'; }
            else { favorColor = '#616161'; favorLevel = '敌对'; }
            
            // 信任度
            const trust = char.trust !== undefined ? char.trust : 50;
            
            // 角色简介（取prompt前30字）
            const desc = char.prompt ? char.prompt.substring(0, 30) + '...' : '神秘的修仙者';
            
            // 头像显示
            const avatarHtml = char.image ? 
                `<img src="${char.image}" style="width: 100%; height: 100%; object-fit: cover; border-radius: 50%;" onerror="this.style.display='none'">` : 
                char.name.charAt(0);
            
            html += `
                <div class="character-item" data-character-id="${char._id || char.id}" style="
                    display: flex;
                    align-items: center;
                    padding: 12px;
                    background: rgba(255,255,255,0.05);
                    border-radius: 10px;
                    margin-bottom: 10px;
                    cursor: pointer;
                    transition: all 0.3s;
                    border: 1px solid rgba(138, 109, 59, 0.2);
                " onmouseover="this.style.background='rgba(138,109,59,0.2)'; this.style.borderColor='rgba(138,109,59,0.5)'" onmouseout="this.style.background='rgba(255,255,255,0.05)'; this.style.borderColor='rgba(138,109,59,0.2)'">
                    <div style="
                        width: 50px;
                        height: 50px;
                        border-radius: 50%;
                        background: ${char.color || '#8a6d3b'};
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        font-size: 20px;
                        margin-right: 12px;
                        border: 2px solid ${favorColor}60;
                        flex-shrink: 0;
                        overflow: hidden;
                    ">${avatarHtml}</div>
                    <div style="flex: 1; min-width: 0;">
                        <div style="
                            font-weight: bold;
                            color: #fff;
                            font-size: 15px;
                            margin-bottom: 3px;
                        ">${char.name}</div>
                        <div style="
                            color: rgba(255,255,255,0.5);
                            font-size: 11px;
                            white-space: nowrap;
                            overflow: hidden;
                            text-overflow: ellipsis;
                        ">${desc}</div>
                        <div style="
                            display: flex;
                            gap: 10px;
                            margin-top: 4px;
                            font-size: 11px;
                        ">
                            <span style="color: ${favorColor};">❤️ ${char.favor || 0}</span>
                            <span style="color: #4CAF50;">🤝 ${trust}</span>
                        </div>
                    </div>
                    <div style="
                        text-align: center;
                        margin-left: 10px;
                        flex-shrink: 0;
                    ">
                        <div style="
                            font-size: 11px;
                            padding: 3px 8px;
                            background: ${favorColor}20;
                            border: 1px solid ${favorColor}60;
                            border-radius: 10px;
                            color: ${favorColor};
                            font-weight: bold;
                        ">${favorLevel}</div>
                    </div>
                </div>
            `;
        });
        
        container.innerHTML = html;
        
        // 添加点击事件
        container.querySelectorAll('.character-item').forEach(item => {
            item.addEventListener('click', () => {
                const charId = item.dataset.characterId;
                showCharacterDetail(charId);
            });
        });
    }
    
    // 显示角色详情（v2.0：状态只读本地）
    async function showCharacterDetail(characterId) {
        console.log('查看角色详情:', characterId);

        // 从全局角色模板数据获取基础信息
        let char = window.currentGameCharacters?.find(c => c._id === characterId || c.id === characterId);

        // 如果全局没有，尝试从API获取模板（只读 Layer 2）
        if (!char) {
            try {
                const API_BASE = getAPIBase();
                const response = await fetch(`${API_BASE}/characters/${characterId}`, {
                    headers: getAuthHeaders()
                });
                if (response.ok) {
                    const result = await response.json();
                    if (result.success && result.data) {
                        char = result.data;
                    }
                }
            } catch (e) {
                console.warn('获取角色模板失败:', e);
            }
        }

        if (!char) {
            showToast('未找到角色数据', 'error');
            return;
        }

        // v2.0：从本地存档状态读取运行时数据
        const saveId = localStorage.getItem('galgame_current_save_id');
        let localState = {};
        if (saveId && window.saveStateBridge) {
            try {
                const key = window.saveStateBridge.getStorageKeys().characterStates(saveId);
                const data = localStorage.getItem(key);
                if (data) {
                    const states = JSON.parse(data);
                    localState = states[characterId] || {};
                    // 如果ID不匹配，尝试按角色名称回退
                    if (!localState.favor && char.name) {
                        const byName = Object.values(states).find(s => s.name === char.name);
                        if (byName) localState = byName;
                    }
                }
            } catch (e) {
                console.warn('[CharactersPanel] 读取本地角色状态失败:', e);
            }
        }

        // v2.2 FIX: 如果 localState 是从模板回退填充的（未经过实际游戏演化），
        // 则忽略它，直接使用 API 返回的最新模板值
        const isFallbackState = localState._source === 'template_fallback';
        // 额外兜底：如果 localState 恰好是硬编码默认值且没有 _hasBeenModified 标记，
        // 也视为可能是旧的回退值，优先使用 API 模板值
        const isProbablyOldDefault = localState.favor === 50 && localState.trust === 50 && localState.mood === '平静' && !localState._hasBeenModified;
        if (isFallbackState || isProbablyOldDefault) {
            localState = {};
        }

        // 后备：从 SessionManager 读取
        const sessionState = window.sessionManager ? window.sessionManager.getCharacterState() : {};
        const currentSessionCharacterId = window.sessionManager ? (window.sessionManager.characterId || window.sessionManager.sessionData?.characterId) : null;

        // 检测 sessionState 是否仍是默认值（未经过游戏演化）
        // v2.1 FIX: 增加 _source 检查，避免玩家恰好调整回50时被误判为初始状态
        function isDefaultSessionState(state) {
            if (!state) return true;
            // 明确标记为模板回退值的，认为是初始状态
            if (state._source === 'template_fallback') return true;
            // 旧数据兼容：没有 _source 且所有值都是硬编码默认值的
            const isHardcodedDefault = state.favor === 50 && state.trust === 50 && state.mood === '平静';
            return isHardcodedDefault && !state._hasBeenModified;
        }

        // v2.2 FIX: sessionState 只应用于当前正在对话的角色
        const isCurrentCharacter = characterId === currentSessionCharacterId;
        const useInitialState = isCurrentCharacter ? isDefaultSessionState(sessionState) : true;
        const effectiveSessionState = isCurrentCharacter ? sessionState : null;

        // 合并数据：模板基础信息 + 本地运行时状态
        // 优先级：localState(非回退) > sessionState(仅当前角色且非默认时) > initialState(模板初始值) > 兼容字段 > relationship > 默认值
        const charData = {
            ...char,
            favor: localState.favor ?? (useInitialState ? char.initialState?.favor : effectiveSessionState?.favor) ?? char.favor ?? char.relationship?.favor ?? 50,
            trust: localState.trust ?? (useInitialState ? char.initialState?.trust : effectiveSessionState?.trust) ?? char.trust ?? char.relationship?.trust ?? 50,
            mood: localState.mood ?? (useInitialState ? char.initialState?.mood : effectiveSessionState?.mood) ?? char.mood ?? char.relationship?.mood ?? '平静'
        };

        console.log('角色详情数据 (v2.0):', charData);

        // 记录当前查看的角色ID（用于经历管理操作）
        window.currentDetailCharacterId = characterId;

        // 创建详情弹窗
        createCharacterDetailModal(characterId, charData);
    }
    
    // 创建角色详情弹窗
    function createCharacterDetailModal(characterId, charData) {
        // 移除已存在的弹窗
        const existingModal = document.getElementById('character-detail-modal');
        if (existingModal) existingModal.remove();
        
        // 好感度等级和颜色
        let favorLevel = '敌对', favorColor = '#616161', favorEmoji = '💀';
        let trustLevel = '防备', trustColor = '#ff5722';
        if (charData.favor >= 80) { 
            favorLevel = '热恋'; favorColor = '#ff1744'; favorEmoji = '💖';
            trustLevel = '托付'; trustColor = '#e91e63';
        }
        else if (charData.favor >= 60) { 
            favorLevel = '友好'; favorColor = '#ff6b9d'; favorEmoji = '💕';
            trustLevel = '信任'; trustColor = '#9c27b0';
        }
        else if (charData.favor >= 40) { 
            favorLevel = '中立'; favorColor = '#ffb347'; favorEmoji = '💛';
            trustLevel = '观察'; trustColor = '#ff9800';
        }
        else if (charData.favor >= 20) { 
            favorLevel = '冷淡'; favorColor = '#9e9e9e'; favorEmoji = '💚';
            trustLevel = '警惕'; trustColor = '#795548';
        }
        
        const trust = charData.trust !== undefined ? charData.trust : 50;
        const mood = charData.mood || (charData.stats && charData.stats.mood) || '平静';
        const encounters = charData.meetCount || (charData.stats && charData.stats.encounters) || 1;
        const dialogueTurns = charData.dialogueCount || (charData.stats && charData.stats.dialogueTurns) || 0;
        
        // 心情表情（与基础表情 CG 8 键对齐：calm/happy/sad/angry/surprise/hurt/shy/serious）
        const moodEmoji = {
            '平静': '😌', '开心': '😊', '悲伤': '😔', '低落': '😔',
            '生气': '😠', '惊讶': '😲', '受伤': '🤕', '害羞': '😳', '严肃': '😐',
            '紧张': '😰', '好奇': '🤔'
        }[mood] || '😌';
        
        // 图片地址处理（兼容 V1/V2 格式）
        const imageUrl = charData.image || charData.visual?.avatar || charData.visual?.cover || charData.imageUrl || '';
        const displayImage = imageUrl && imageUrl.length > 5;
        
        const modal = document.createElement('div');
        modal.id = 'character-detail-modal';
        modal.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            right: 0;
            bottom: 0;
            background: rgba(0,0,0,0.85);
            z-index: 3000;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 20px;
        `;
        
        // 弹窗HTML内容
        modal.innerHTML = generateModalHTML(characterId, charData, {
            favorLevel, favorColor, favorEmoji, trustLevel, trustColor,
            trust, mood, moodEmoji, encounters, dialogueTurns, imageUrl, displayImage
        });
        
        document.body.appendChild(modal);
        
        // 点击背景关闭
        modal.addEventListener('click', (e) => {
            if (e.target === modal) modal.remove();
        });
        
        // 加载角色经历
        loadCharacterExperiences(characterId);
        
        // v2.0: 加载关系时间线
        loadRelationshipTimeline(characterId);
    }
    
    // 加载关系时间线 (v2.0)
    function loadRelationshipTimeline(characterId) {
        const container = document.getElementById('relationship-timeline');
        if (!container) return;
        
        const saveId = localStorage.getItem('galgame_current_save_id') || 'default';
        const key = `galgame_save_${saveId}_timeline_${characterId}`;
        
        try {
            const raw = localStorage.getItem(key);
            const timeline = raw ? JSON.parse(raw) : [];
            
            if (timeline.length === 0) {
                container.innerHTML = `
                    <div style="color: rgba(255,255,255,0.4); font-size: 12px; text-align: center; padding: 10px;">
                        暂无记录
                    </div>
                `;
                return;
            }
            
            // 生成 SVG 折线图 + 文本列表
            const chartHtml = renderTimelineChart(timeline);
            const listHtml = renderTimelineList(timeline.slice(-5).reverse());
            
            container.innerHTML = chartHtml + listHtml;
        } catch (e) {
            console.warn('[CharactersPanel] 加载关系时间线失败:', e);
            container.innerHTML = `
                <div style="color: rgba(255,255,255,0.4); font-size: 12px; text-align: center; padding: 10px;">
                    加载失败
                </div>
            `;
        }
    }
    
    // 渲染 SVG 关系变化折线图
    function renderTimelineChart(timeline) {
        // 取最近20条事件计算数值序列
        const events = timeline.slice(-20);
        const data = [];
        let f = events[0].favorBefore ?? 50;
        let t = events[0].trustBefore ?? 50;
        
        for (const event of events) {
            if (event.favorBefore !== undefined) f = event.favorBefore;
            if (event.trustBefore !== undefined) t = event.trustBefore;
            f = Math.max(0, Math.min(100, f + (event.favorDelta || 0)));
            t = Math.max(0, Math.min(100, t + (event.trustDelta || 0)));
            data.push({ favor: f, trust: t });
        }
        
        if (data.length < 2) return '';
        
        const W = 330, H = 110;
        const P = { top: 10, right: 10, bottom: 20, left: 30 };
        const cw = W - P.left - P.right;
        const ch = H - P.top - P.bottom;
        const n = data.length;
        
        function x(i) { return P.left + (i / (n - 1)) * cw; }
        function y(v) { return P.top + (1 - v / 100) * ch; }
        
        // 生成折线路径
        const favorPath = data.map((d, i) => `${i === 0 ? 'M' : 'L'} ${x(i)} ${y(d.favor)}`).join(' ');
        const trustPath = data.map((d, i) => `${i === 0 ? 'M' : 'L'} ${x(i)} ${y(d.trust)}`).join(' ');
        
        // 生成数据点
        const favorDots = data.map((d, i) => `<circle cx="${x(i)}" cy="${y(d.favor)}" r="2.5" fill="#ff6b9d"/>`).join('');
        const trustDots = data.map((d, i) => `<circle cx="${x(i)}" cy="${y(d.trust)}" r="2.5" fill="#4fc3f7"/>`).join('');
        
        // Y轴刻度
        const yTicks = [0, 50, 100].map(v => `
            <line x1="${P.left - 4}" y1="${y(v)}" x2="${P.left}" y2="${y(v)}" stroke="rgba(255,255,255,0.2)" stroke-width="1"/>
            <text x="${P.left - 6}" y="${y(v) + 3}" text-anchor="end" font-size="9" fill="rgba(255,255,255,0.4)">${v}</text>
        `).join('');
        
        return `
            <div style="margin-bottom: 8px;">
                <svg viewBox="0 0 ${W} ${H}" style="width: 100%; height: ${H}px; display: block;">
                    <!-- 网格线 -->
                    <line x1="${P.left}" y1="${y(0)}" x2="${W - P.right}" y2="${y(0)}" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>
                    <line x1="${P.left}" y1="${y(50)}" x2="${W - P.right}" y2="${y(50)}" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>
                    <line x1="${P.left}" y1="${y(100)}" x2="${W - P.right}" y2="${y(100)}" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>
                    
                    <!-- 好感折线 -->
                    <path d="${favorPath}" fill="none" stroke="#ff6b9d" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                    ${favorDots}
                    
                    <!-- 信任折线 -->
                    <path d="${trustPath}" fill="none" stroke="#4fc3f7" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                    ${trustDots}
                    
                    <!-- Y轴 -->
                    <line x1="${P.left}" y1="${P.top}" x2="${P.left}" y2="${H - P.bottom}" stroke="rgba(255,255,255,0.15)" stroke-width="1"/>
                    ${yTicks}
                    
                    <!-- 图例 -->
                    <text x="${W - P.right}" y="${P.top + 10}" text-anchor="end" font-size="9" fill="#ff6b9d">好感</text>
                    <text x="${W - P.right}" y="${P.top + 22}" text-anchor="end" font-size="9" fill="#4fc3f7">信任</text>
                </svg>
            </div>
        `;
    }
    
    // 渲染文本时间线列表
    function renderTimelineList(events) {
        const html = events.map(event => {
            const time = new Date(event.timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
            let icon = '•';
            let text = '';
            let color = 'rgba(255,255,255,0.6)';
            
            if (event.favorDelta > 0) { icon = '💖'; color = '#ff6b9d'; text = `好感 +${event.favorDelta}`; }
            else if (event.favorDelta < 0) { icon = '💔'; color = '#9e9e9e'; text = `好感 ${event.favorDelta}`; }
            else if (event.trustDelta > 0) { icon = '🤝'; color = '#4fc3f7'; text = `信任 +${event.trustDelta}`; }
            else if (event.trustDelta < 0) { icon = '😰'; color = '#ff9800'; text = `信任 ${event.trustDelta}`; }
            else if (event.newMood) { icon = '😶'; text = `心情: ${event.newMood}`; }
            
            return `
                <div style="display: flex; align-items: center; gap: 6px; padding: 3px 0; font-size: 11px; color: ${color}; border-bottom: 1px solid rgba(255,255,255,0.05);">
                    <span style="font-size: 10px; color: rgba(255,255,255,0.3);">${time}</span>
                    <span>${icon}</span>
                    <span>${text}</span>
                </div>
            `;
        }).join('');
        
        return `<div style="border-top: 1px solid rgba(255,255,255,0.08); padding-top: 6px;">${html}</div>`;
    }
    
    // 生成弹窗HTML
    function generateModalHTML(characterId, charData, styles) {
        const { favorLevel, favorColor, favorEmoji, trustLevel, trustColor, trust, mood, moodEmoji, encounters, dialogueTurns, imageUrl, displayImage } = styles;
        
        return `
            <div style="
                background: linear-gradient(135deg, #1a1a2e, #16213e);
                border: 1px solid rgba(138, 109, 59, 0.4);
                border-radius: 20px;
                max-width: 800px;
                width: 100%;
                max-height: 90vh;
                overflow: hidden;
                position: relative;
                display: flex;
                flex-direction: column;
            ">
                <!-- 顶部标题栏 -->
                <div style="
                    background: linear-gradient(90deg, rgba(138,109,59,0.3), transparent);
                    padding: 20px 25px;
                    border-bottom: 1px solid rgba(138,109,59,0.2);
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                ">
                    <h2 style="color: #d4a574; margin: 0; font-size: 20px;">👤 角色详情</h2>
                    <button onclick="document.getElementById('character-detail-modal').remove()" style="
                        background: none;
                        border: none;
                        color: rgba(255,255,255,0.6);
                        font-size: 24px;
                        cursor: pointer;
                        padding: 0;
                        width: 32px;
                        height: 32px;
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        border-radius: 50%;
                        transition: all 0.2s;
                    " onmouseover="this.style.background='rgba(255,255,255,0.1)'; this.style.color='#fff'" 
                       onmouseout="this.style.background='none'; this.style.color='rgba(255,255,255,0.6)'">&times;</button>
                </div>
                
                <!-- 内容区域 - 左右分栏 -->
                <div style="display: flex; flex: 1; overflow: hidden;">
                    <!-- 左侧：角色立绘区 -->
                    <div style="
                        width: 260px;
                        background: rgba(0,0,0,0.3);
                        display: flex;
                        flex-direction: column;
                        align-items: center;
                        justify-content: flex-start;
                        padding: 25px;
                        border-right: 1px solid rgba(138,109,59,0.2);
                        overflow-y: auto;
                    ">
                        <!-- 角色图片/头像 -->
                        <div style="
                            width: 200px;
                            height: 260px;
                            border-radius: 12px;
                            overflow: hidden;
                            border: 3px solid ${favorColor};
                            box-shadow: 0 0 30px ${favorColor}40;
                            margin-bottom: 15px;
                            position: relative;
                            background: ${charData.color || '#8a6d3b'};
                        " id="char-detail-avatar">
                            ${displayImage ? `
                                <img src="${imageUrl}" style="width: 100%; height: 100%; object-fit: cover; display: block;" 
                                     onload="console.log('角色图片加载成功:', '${charData.name}')"
                                     onerror="console.log('角色图片加载失败:', '${charData.name}', '${imageUrl}'); this.style.display='none'; document.getElementById('avatar-fallback-${characterId}').style.display='flex';">
                                <div id="avatar-fallback-${characterId}" style="display: none; width: 100%; height: 100%; position: absolute; top: 0; left: 0; 
                                            align-items: center; justify-content: center; font-size: 80px; color: rgba(255,255,255,0.9); background: ${charData.color || '#8a6d3b'};">
                                    ${charData.name ? charData.name.charAt(0) : '?'}
                                </div>
                            ` : `
                                <div style="width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; font-size: 80px; color: rgba(255,255,255,0.9);">
                                    ${charData.name ? charData.name.charAt(0) : '?'}
                                </div>
                            `}
                            <!-- 心情标签 -->
                            <div style="
                                position: absolute;
                                bottom: 10px;
                                right: 10px;
                                background: rgba(0,0,0,0.8);
                                padding: 6px 12px;
                                border-radius: 15px;
                                font-size: 12px;
                                color: #fff;
                                display: flex;
                                align-items: center;
                                gap: 4px;
                                border: 1px solid rgba(255,255,255,0.2);
                            ">
                                ${moodEmoji} ${mood}
                            </div>
                        </div>
                        
                        <!-- 角色名称 -->
                        <h3 style="color: #fff; margin: 0 0 8px 0; font-size: 22px; text-align: center;">${charData.name}</h3>
                        
                        <!-- 好感度等级标签 -->
                        <div style="
                            background: ${favorColor}20;
                            border: 1px solid ${favorColor}60;
                            padding: 6px 18px;
                            border-radius: 20px;
                            font-size: 14px;
                            color: ${favorColor};
                            font-weight: bold;
                            display: flex;
                            align-items: center;
                            gap: 6px;
                            margin-bottom: 15px;
                        ">
                            ${favorEmoji} ${favorLevel}
                        </div>
                        
                        <!-- 角色简介 -->
                        <p style="
                            color: rgba(255,255,255,0.6); 
                            font-size: 12px; 
                            text-align: center; 
                            line-height: 1.6;
                            margin: 0;
                            padding: 0 10px;
                        ">
                            ${charData.prompt ? charData.prompt.substring(0, 60) + '...' : '神秘的修仙者'}
                        </p>
                    </div>
                    
                    <!-- 右侧：属性面板 -->
                    <div style="flex: 1; padding: 25px; overflow-y: auto;">
                        <!-- 好感度条 -->
                        <div style="margin-bottom: 18px;">
                            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
                                <span style="color: rgba(255,255,255,0.7); font-size: 13px;">💕 好感度</span>
                                <span style="color: ${favorColor}; font-weight: bold; font-size: 16px;">${charData.favor}/100</span>
                            </div>
                            <div style="height: 10px; background: rgba(255,255,255,0.1); border-radius: 5px; overflow: hidden;">
                                <div style="
                                    width: ${charData.favor}%; 
                                    height: 100%; 
                                    background: linear-gradient(90deg, ${favorColor}80, ${favorColor}); 
                                    border-radius: 5px;
                                    transition: width 0.5s ease;
                                    box-shadow: 0 0 10px ${favorColor}40;
                                "></div>
                            </div>
                        </div>
                        
                        <!-- 信任度条 -->
                        <div style="margin-bottom: 20px;">
                            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
                                <span style="color: rgba(255,255,255,0.7); font-size: 13px;">🤝 信任度</span>
                                <span style="color: ${trustColor}; font-weight: bold; font-size: 14px;">${trust}/100 (${trustLevel})</span>
                            </div>
                            <div style="height: 6px; background: rgba(255,255,255,0.1); border-radius: 3px; overflow: hidden;">
                                <div style="
                                    width: ${trust}%; 
                                    height: 100%; 
                                    background: ${trustColor}; 
                                    border-radius: 3px;
                                    transition: width 0.5s ease;
                                "></div>
                            </div>
                        </div>
                        
                        <!-- 属性网格 -->
                        <div style="
                            display: grid;
                            grid-template-columns: 1fr 1fr;
                            gap: 10px;
                            margin-bottom: 20px;
                        ">
                            <div style="
                                background: rgba(255,255,255,0.05); 
                                padding: 12px; 
                                border-radius: 10px;
                                border: 1px solid rgba(255,255,255,0.1);
                            ">
                                <div style="font-size: 11px; color: rgba(255,255,255,0.5); margin-bottom: 4px;">相遇次数</div>
                                <div style="font-size: 20px; color: #FF9800; font-weight: bold;">${encounters}</div>
                            </div>
                            <div style="
                                background: rgba(255,255,255,0.05); 
                                padding: 12px; 
                                border-radius: 10px;
                                border: 1px solid rgba(255,255,255,0.1);
                            ">
                                <div style="font-size: 11px; color: rgba(255,255,255,0.5); margin-bottom: 4px;">对话轮数</div>
                                <div style="font-size: 20px; color: #9C27B0; font-weight: bold;">${dialogueTurns}</div>
                            </div>
                        </div>
                        
                        <!-- 角色设定 -->
                        <div style="margin-bottom: 20px;">
                            <h4 style="color: #d4a574; font-size: 13px; margin: 0 0 8px 0; display: flex; align-items: center; gap: 5px;">
                                <span>📝</span> 角色设定
                            </h4>
                            <p style="
                                color: rgba(255,255,255,0.7); 
                                font-size: 12px; 
                                line-height: 1.6; 
                                margin: 0;
                                padding: 12px;
                                background: rgba(0,0,0,0.2);
                                border-radius: 8px;
                                max-height: 80px;
                                overflow-y: auto;
                            ">
                                ${charData.prompt || charData.description || '一位神秘的修仙者，等待着与你编写属于你们的故事...'}
                            </p>
                        </div>
                        
                        <!-- 角色近期经历 -->
                        <div>
                            <h4 style="color: #d4a574; font-size: 13px; margin: 0 0 10px 0; display: flex; align-items: center; gap: 5px;">
                                <span>📜</span> 角色近期经历
                            </h4>
                            <div id="character-experiences" style="
                                background: rgba(0,0,0,0.2);
                                border-radius: 10px;
                                padding: 12px;
                                min-height: 60px;
                                max-height: 150px;
                                overflow-y: auto;
                            ">
                                <div style="color: rgba(255,255,255,0.4); font-size: 12px; text-align: center; padding: 20px;">
                                    加载中...
                                </div>
                            </div>
                        </div>
                        
                        <!-- 关系时间线 (v2.0) -->
                        <div style="margin-top: 12px;">
                            <h4 style="color: #d4a574; font-size: 13px; margin: 0 0 10px 0; display: flex; align-items: center; gap: 5px;">
                                <span>📈</span> 关系变化
                            </h4>
                            <div id="relationship-timeline" style="
                                background: rgba(0,0,0,0.2);
                                border-radius: 10px;
                                padding: 12px;
                                min-height: 40px;
                                max-height: 200px;
                                overflow-y: auto;
                            ">
                                <div style="color: rgba(255,255,255,0.4); font-size: 12px; text-align: center; padding: 10px;">
                                    暂无记录
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `;
    }
    
    // 渲染经历到容器（v2.0：支持模板经历和AI生成经历）
    function renderExperiencesToContainer(container, experiences) {
        console.log('[CharactersPanel] renderExperiencesToContainer, 经历数:', experiences?.length, '首条:', experiences?.[0] ? JSON.stringify(experiences[0]).substring(0,200) : '无');
        if (!experiences || experiences.length === 0) {
            container.innerHTML = `
                <div style="color: rgba(255,255,255,0.4); font-size: 12px; text-align: center; padding: 15px;">
                    暂无角色经历<br>
                    <span style="font-size: 11px;">与角色互动后会自动记录</span>
                </div>
            `;
            return;
        }
        
        // 分类统计（v2.4: 修复 - 增加兜底分类，避免经历被遗漏）
        const templateExps = experiences.filter(e => e.origin?.type === 'template' || e.source === 'template' || e.isTemplate);
        const aiExps = experiences.filter(e => e.origin?.type === 'ai-generated' || e.source === 'ai-generated' || e.source === 'manual-edited');
        // 兜底：未被分类的经历也显示
        const otherExps = experiences.filter(e => !templateExps.includes(e) && !aiExps.includes(e));
        
        console.log('[CharactersPanel] 经历分类 - 模板:', templateExps.length, 'AI:', aiExps.length, '其他:', otherExps.length);
        
        let html = '';
        
        // 模板经历区域
        if (templateExps.length > 0) {
            html += `
                <div style="margin-bottom: 10px;">
                    <div style="font-size: 10px; color: rgba(255,255,255,0.3); margin-bottom: 6px; display: flex; align-items: center; gap: 4px;">
                        <span>📌</span> 剧情经历 (${templateExps.length})
                    </div>
            `;
            html += templateExps.map(exp => renderExperienceItem(exp)).join('');
            html += `</div>`;
        }
        
        // AI生成经历区域
        if (aiExps.length > 0) {
            html += `
                <div style="margin-bottom: 10px;">
                    <div style="font-size: 10px; color: rgba(255,255,255,0.3); margin-bottom: 6px; display: flex; align-items: center; gap: 4px;">
                        <span>🤖</span> AI生成经历 (${aiExps.length})
                    </div>
            `;
            html += aiExps.map(exp => renderExperienceItem(exp, true)).join('');
            html += `</div>`;
        }
        
        // 兜底：其他经历区域
        if (otherExps.length > 0) {
            html += `
                <div style="margin-bottom: 10px;">
                    <div style="font-size: 10px; color: rgba(255,255,255,0.3); margin-bottom: 6px; display: flex; align-items: center; gap: 4px;">
                        <span>📝</span> 其他经历 (${otherExps.length})
                    </div>
            `;
            html += otherExps.map(exp => renderExperienceItem(exp, true)).join('');
            html += `</div>`;
        }
        
        // 管理按钮
        const currentSaveId = localStorage.getItem('galgame_current_save_id');
        // ★★A4/P2-1 **撤回**（2026-09-16）：本入口 URL 是 **P2-16·D17（雷定音）明文冻结**的
        //   ——`playerguard2-p216-template.test.js` T45①「NPC 两条入口 URL **逐字**在场（改前改后同串）」、
        //   T45②「NPC 侧**不带标记**（一字不加）」。给本入口补 `game=`/`verifySave=1` 会让 T45 + T14 双红
        //   ⇒ 那不是"顺手修好"，而是**推翻一条定音**。按定音律：**先定音、后施工**。
        //   ⇒ 本行**保持逐字不变**；修复方案与冲突说明见
        //     `docs/运志/TD-20260916-BATCHA_玩家可见缺陷小批_施工令.md` §七（A4 待定音）。
        html += `
            <div style="display: flex; gap: 8px; margin-top: 10px; justify-content: center;">
                <button onclick="window.open('experience-editor.html?save=${currentSaveId}', '_blank')" style="
                    font-size: 11px; padding: 6px 12px; background: rgba(138,109,59,0.2);
                    border: 1px solid rgba(138,109,59,0.4); border-radius: 6px;
                    color: #d4a574; cursor: pointer; transition: all 0.2s;
                " onmouseover="this.style.background='rgba(138,109,59,0.4)'" 
                   onmouseout="this.style.background='rgba(138,109,59,0.2)'">
                    ✏️ 编辑经历和好感度
                </button>
                <button onclick="window.open('qianlong-editor.html?characterId=' + (window.currentDetailCharacterId||'') + '&save=${currentSaveId}', '_blank')" style="
                    font-size: 11px; padding: 6px 12px; background: rgba(138,109,59,0.2);
                    border: 1px solid rgba(138,109,59,0.4); border-radius: 6px;
                    color: #d4a574; cursor: pointer; transition: all 0.2s;
                " onmouseover="this.style.background='rgba(138,109,59,0.4)'" 
                   onmouseout="this.style.background='rgba(138,109,59,0.2)'">
                    🐉 潜龙珠编辑器
                </button>
            </div>
        `;
        
        container.innerHTML = html;
    }
    
    // 渲染单条经历
    function renderExperienceItem(exp, isAiGenerated = false) {
        const isRevealed = exp.isRevealed !== false && exp.revealed !== false;
        const importanceColor = isRevealed ? ({
            'critical': '#ff1744',
            'high': '#ff6b6d',
            'normal': '#ffb347',
            'low': '#9e9e9e'
        }[exp.importance] || '#ffb347') : '#666';
        
        const date = exp.gameDate || (exp.createdAt ? new Date(exp.createdAt).toLocaleDateString('zh-CN') : '');
        const icon = exp.icon || (isAiGenerated ? '🤖' : '📌');
        const displayTitle = exp.title && exp.title !== '未命名经历' ? exp.title : (exp.description ? exp.description.split(/[。，；！？.,;!?]/)[0].trim().substring(0, 12) : '未命名经历');
        const title = isRevealed ? `${icon} ${displayTitle}` : `🔒 ${displayTitle || '未揭开的往事'}`;
        
        let summary = isRevealed ? (exp.summary || exp.description || '') : '这段回忆还在角色心中沉淀，等待合适的时机被提起...';
        if (exp.playerNote) {
            summary += ` <span style="color:#d4a574;">[备注：${exp.playerNote}]</span>`;
        }
        
        // AI生成经历的额外标签
        let tags = '';
        if (isAiGenerated) {
            const status = exp.status || 'completed';
            const statusEmoji = { 'pending': '⏳', 'generating': '⏳', 'completed': '✅', 'failed': '❌' }[status] || '';
            if (status === 'failed') {
                tags += `<span style="color: #ff6b6b; margin-left: 6px;">${statusEmoji} 生成失败</span>`;
            }
            if (exp.generationRound) {
                tags += `<span style="color: rgba(255,255,255,0.3); margin-left: 6px;">· 第${exp.generationRound}轮</span>`;
            }
        }
        
        const opacity = isRevealed ? '1' : '0.6';
        const expId = exp.id || exp.templateId || '';
        
        // AI生成经历的管理按钮
        let actionButtons = '';
        if (isAiGenerated && exp.canDelete !== false) {
            actionButtons = `
                <div style="display: flex; gap: 8px; margin-top: 6px; align-items: center;">
                    <button onclick="window.deleteCharacterExperience('${expId}', '${window.currentDetailCharacterId || ''}')" 
                        style="font-size: 10px; padding: 2px 8px; background: rgba(255,0,0,0.15); border: 1px solid rgba(255,0,0,0.3); 
                        border-radius: 4px; color: #ff6b6b; cursor: pointer;"
                        onmouseover="this.style.background='rgba(255,0,0,0.3)'" 
                        onmouseout="this.style.background='rgba(255,0,0,0.15)'">
                        🗑️ 删除
                    </button>
                    <button onclick="window.editExperienceNote('${expId}', '${window.currentDetailCharacterId || ''}')" 
                        style="font-size: 10px; padding: 2px 8px; background: rgba(212,165,116,0.15); border: 1px solid rgba(212,165,116,0.3); 
                        border-radius: 4px; color: #d4a574; cursor: pointer;"
                        onmouseover="this.style.background='rgba(212,165,116,0.3)'" 
                        onmouseout="this.style.background='rgba(212,165,116,0.15)'">
                        📝 备注
                    </button>
                    ${exp.status === 'failed' ? `
                    <button onclick="window.retryExperienceGeneration('${expId}', '${window.currentDetailCharacterId || ''}')" 
                        style="font-size: 10px; padding: 2px 8px; background: rgba(76,175,80,0.15); border: 1px solid rgba(76,175,80,0.3); 
                        border-radius: 4px; color: #4CAF50; cursor: pointer;"
                        onmouseover="this.style.background='rgba(76,175,80,0.3)'" 
                        onmouseout="this.style.background='rgba(76,175,80,0.15)'">
                        🔄 重试
                    </button>
                    ` : ''}
                </div>
            `;
        }
        
        return `
            <div style="
                padding: 10px 12px;
                background: rgba(255,255,255,0.05);
                border-radius: 8px;
                margin-bottom: 8px;
                border-left: 3px solid ${importanceColor};
                opacity: ${opacity};
            " class="experience-item" data-exp-id="${expId}">
                <div style="
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    margin-bottom: 4px;
                ">
                    <span style="
                        font-size: 12px; 
                        font-weight: bold; 
                        color: #fff;
                    ">${title}${tags}</span>
                    <span style="
                        font-size: 10px; 
                        color: rgba(255,255,255,0.5);
                    ">${date}</span>
                </div>
                <p style="
                    font-size: 11px; 
                    color: rgba(255,255,255,0.7); 
                    margin: 0;
                    line-height: 1.5;
                    display: -webkit-box;
                    -webkit-line-clamp: 2;
                    -webkit-box-orient: vertical;
                    overflow: hidden;
                ">${summary}</p>
                ${actionButtons}
            </div>
        `;
    }
    
    // 加载角色经历（v3.0 · TD-YAOCHAIN-P3 ★2A 雷定音 A 双轨治理 2026-08-22）：
    // 优先读后端经历珠端点 /chronicle/experiences/panel（封珠即凝·世界观一致，含爻位/变卦/形相层）；
    // localStorage 旧链（v2.0 客户端独立 AI 生成）降级为 fallback——仅端点失败时兜底，勿硬删（防离线断裂）。
    // 端点成功（含 0 珠）以后端为准：双轨收口的语义就是「后端珠是玩家面的唯一权威」。
    async function loadCharacterExperiences(characterId) {
        console.log('[CharactersPanel] loadCharacterExperiences v3.0 for', characterId);
        const container = document.getElementById('character-experiences');
        if (!container) return;

        const currentSaveId = localStorage.getItem('galgame_current_save_id');
        const gameId = window.currentWorld?._id;

        // v3.0 主链：后端经历珠端点
        if (currentSaveId && gameId) {
            try {
                const API_BASE = getAPIBase();
                const url = `${API_BASE}/games/${encodeURIComponent(gameId)}/chronicle/experiences/panel?saveId=${encodeURIComponent(currentSaveId)}&characterId=${encodeURIComponent(characterId)}`;
                const res = await fetch(url, { headers: getAuthHeaders() });
                const data = await res.json();
                if (data.success && data.data) {
                    console.log('[CharactersPanel] 后端经历珠:', data.data.total, '颗，houtian:', data.data.houtian ? '有' : '无');
                    renderBackendBeadsToContainer(container, data.data);
                    return;
                }
                console.warn('[CharactersPanel] 后端经历珠端点返回失败，降级 localStorage 旧链:', data.message);
            } catch (e) {
                console.warn('[CharactersPanel] 后端经历珠端点不可达，降级 localStorage 旧链:', e);
            }
        }

        // fallback：localStorage 旧链（v2.0 原逻辑保留——离线/端点失败兜底）
        if (currentSaveId) {
            try {
                const cached = localStorage.getItem(`galgame_save_${currentSaveId}_experiences`);
                if (cached) {
                    const parsed = JSON.parse(cached);
                    const characterExps = (parsed[characterId] || [])
                        .sort((a, b) => new Date(b.createdAt || b.timestamp) - new Date(a.createdAt || a.timestamp))
                        .slice(0, 5);

                    if (characterExps.length > 0) {
                        renderExperiencesToContainer(container, characterExps);
                        return;
                    }
                }
            } catch (e) {
                console.warn('[CharactersPanel] 读取存档经历缓存失败:', e);
            }
        }

        container.innerHTML = `
            <div style="color: rgba(255,255,255,0.4); font-size: 12px; text-align: center; padding: 15px;">
                暂无角色经历<br>
                <span style="font-size: 11px;">与角色互动后会自动记录</span>
            </div>
        `;
    }

    // v3.0：渲染后端经历珠（TD-YAOCHAIN-P3 ★2A）——condensedText + 爻位 + 变卦 from→to + 形相层
    function renderBackendBeadsToContainer(container, data) {
        const beads = data.experiences || [];
        let html = '';

        // 形相层摘要行（houtian：只注当前偏移+基线版本，对齐段14 段长预算纪律）
        if (data.houtian && data.houtian.yaoDrift) {
            const YAO_NAMES = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'];
            const drifts = [];
            for (let i = 0; i < 6; i++) {
                const v = data.houtian.yaoDrift[String(i)];
                if (typeof v !== 'number') continue;
                if (v > 0.5) drifts.push(`${YAO_NAMES[i]}偏阳`);
                else if (v < 0.5) drifts.push(`${YAO_NAMES[i]}偏阴`);
            }
            if (drifts.length > 0) {
                const ver = data.houtian.manifestationBaseline?.version || 1;
                html += `
                    <div style="font-size: 10px; color: rgba(212,165,116,0.8); margin-bottom: 8px; padding: 6px 8px;
                         background: rgba(138,109,59,0.12); border-radius: 6px; line-height: 1.5;">
                        🌓 后天形相：${drifts.join(' · ')}（基线 v${ver}）
                    </div>
                `;
            }
        }

        // 六爻流转轨迹（houtian.driftHistory·单爻漂移·"这段经历=一次爻动"——2026-09-08 观测台补显示·消"普通珠爻变不可见"误解）
        const dh = data.houtian?.driftHistory;
        if (Array.isArray(dh) && dh.length > 0) {
            const YAO_NAMES = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'];
            const trails = dh.slice(-6).map(d => {
                const n = (typeof d.yao === 'number' && YAO_NAMES[d.yao]) ? YAO_NAMES[d.yao] : `爻${d.yao}`;
                return `${n} ${d.from}→${d.to}${d.beadId ? '·珠依' : ''}`;
            });
            html += `
                <div style="font-size: 10px; color: rgba(140,170,200,0.8); margin-bottom: 8px; padding: 6px 8px;
                     background: rgba(90,120,160,0.1); border-radius: 6px; line-height: 1.5;">
                    ⚛ 六爻流转：${trails.join(' · ')}
                </div>
            `;
        }

        if (beads.length === 0) {
            html += `
                <div style="color: rgba(255,255,255,0.4); font-size: 12px; text-align: center; padding: 15px;">
                    暂无角色经历<br>
                    <span style="font-size: 11px;">与角色互动后会自动记录</span>
                </div>
            `;
            container.innerHTML = html;
            return;
        }

        html += `
            <div style="font-size: 10px; color: rgba(255,255,255,0.3); margin-bottom: 6px; display: flex; align-items: center; gap: 4px;">
                <span>📿</span> 经历珠 (${beads.length})
            </div>
        `;
        // 2026-09-08 按类列珠：按 eventType 分组（经历/爻变/凝练/对话...·每颗可见分类）
        const EVENT_CN = {
            experience: '经历', yaobian: '爻变', consolidated: '凝练', dialogue: '对话', move: '移动',
            subjective_sensing: '主观', state_change: '状态', event_trigger: '触发', combat: '战斗',
            relationship: '关系', faction_change: '势力', world_event: '世界', celestial_change: '天象',
            told: '听说'   // ★TD-INTELSPREAD-T1（2026-11-23）：转告珠（被告知通路）——两处 EVENT_CN 同批同值（会典 85 形态① 同族·不合并只一致）
        };
        const groups = {};
        (beads || []).forEach(b => { const k = EVENT_CN[b.eventType] || b.eventType || '其他'; (groups[k] = groups[k] || []).push(b); });
        Object.keys(groups).forEach(cls => {
            if (html.length > 20) html += '<div style="height: 6px"></div>';
            html += `<div style="font-size: 11px; color: rgba(212,165,116,0.95); margin: 6px 0 4px;">▍${cls} (${groups[cls].length})</div>`;
            html += groups[cls].map(b => renderBackendBeadItem(b)).join('');
        });
        container.innerHTML = html;
    }

    // v3.0：渲染单条后端经历珠
    function renderBackendBeadItem(bead) {
        const summary = bead.summary || '';
        const displayTitle = summary.split(/[。，；！？\n]/)[0].trim().substring(0, 14) || '爻变经历';
        const star = bead.isCoreMoment ? '⭐ ' : '';
        // 2026-09-08 珠子分类：eventType→中文分类标识 + 与谁相关(可读名·非ID)
        const EVENT_CN = {
            experience: '经历', yaobian: '爻变', consolidated: '凝练', dialogue: '对话', move: '移动',
            subjective_sensing: '主观', state_change: '状态', event_trigger: '触发', combat: '战斗',
            relationship: '关系', faction_change: '势力', world_event: '世界', celestial_change: '天象',
            told: '听说'   // ★TD-INTELSPREAD-T1（2026-11-23）：转告珠（被告知通路）——两处 EVENT_CN 同批同值（会典 85 形态① 同族·不合并只一致）
        };
        const cn = EVENT_CN[bead.eventType] || bead.eventType || '珠';
        const rel = (bead.targetCharNames || []).filter(Boolean);
        const relLine = rel.length ? ` · 与${rel.join('/')}相关` : '';
        const classLine = `<span style="font-size: 10px; color: rgba(212,165,116,0.9);">${cn}</span>`;
        // 标签行：爻位 + 变卦 from→to + 合并版数（Y-P1 孤珠成链）
        const tags = [];
        if (bead.yaoName) tags.push(bead.yaoName);
        if (bead.fromHexagram && bead.toHexagram && bead.fromHexagram !== bead.toHexagram) {
            tags.push(`${bead.fromHexagram}→${bead.toHexagram}`);
        } else if (bead.fromHexagram) {
            tags.push(bead.fromHexagram);
        }
        if (bead.updateCount > 1) tags.push(`第${bead.updateCount}版`);
        const tagLine = tags.length > 0
            ? `<div style="font-size: 10px; color: rgba(138,180,255,0.7); margin-top: 4px;">${tags.join(' · ')}</div>`
            : '';

        return `
            <div style="padding: 8px 10px; margin-bottom: 8px; background: rgba(255,255,255,0.04);
                 border-left: 2px solid rgba(138,180,255,0.4); border-radius: 4px;">
                <div style="font-size: 12px; color: rgba(255,255,255,0.85); margin-bottom: 4px;">
                    ${classLine} ${star}${displayTitle}${relLine}
                    <span style="font-size: 10px; color: rgba(255,255,255,0.3); margin-left: 6px;">${bead.gameDate || ''}</span>
                </div>
                <p style="font-size: 11px; color: rgba(255,255,255,0.7); margin: 0; line-height: 1.5;
                   display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;">${summary}</p>
                ${tagLine}
            </div>
        `;
    }
    
    // 显示提示
    function showToast(message, type = 'info') {
        if (typeof window.showToast === 'function') {
            window.showToast(message, type);
        } else {
            console.log(`[${type}] ${message}`);
        }
    }
    
    // ========== 经历管理操作（v2.0）==========

    /**
     * 删除角色经历
     */
    window.deleteCharacterExperience = function(experienceId, characterId) {
        if (!experienceId || !characterId) return;
        
        if (!confirm('确定要删除这条经历吗？')) return;
        
        const saveId = localStorage.getItem('galgame_current_save_id');
        if (!saveId) return;
        
        try {
            const key = `galgame_save_${saveId}_experiences`;
            const raw = localStorage.getItem(key);
            if (!raw) return;
            
            const experiences = JSON.parse(raw);
            if (!experiences[characterId]) return;
            
            const target = experiences[characterId].find(e => e.id === experienceId);
            if (!target || !target.canDelete) {
                showToast('该经历不可删除', 'error');
                return;
            }
            
            experiences[characterId] = experiences[characterId].filter(e => e.id !== experienceId);
            localStorage.setItem(key, JSON.stringify(experiences));
            
            showToast('✅ 经历已删除', 'success');
            
            // 刷新显示
            loadCharacterExperiences(characterId);
            
            // 触发事件
            window.dispatchEvent(new CustomEvent('experienceDeleted', {
                detail: { characterId, experienceId }
            }));
            
        } catch (e) {
            console.error('[CharactersPanel] 删除经历失败:', e);
            showToast('删除失败', 'error');
        }
    };

    /**
     * 编辑经历备注
     */
    window.editExperienceNote = function(experienceId, characterId) {
        if (!experienceId || !characterId) return;
        
        const saveId = localStorage.getItem('galgame_current_save_id');
        if (!saveId) return;
        
        try {
            const key = `galgame_save_${saveId}_experiences`;
            const raw = localStorage.getItem(key);
            if (!raw) return;
            
            const experiences = JSON.parse(raw);
            if (!experiences[characterId]) return;
            
            const target = experiences[characterId].find(e => e.id === experienceId);
            if (!target) return;
            
            const newNote = prompt('编辑备注:', target.playerNote || '');
            if (newNote === null) return; // 用户取消
            
            target.playerNote = newNote;
            localStorage.setItem(key, JSON.stringify(experiences));
            
            showToast('✅ 备注已更新', 'success');
            loadCharacterExperiences(characterId);
            
        } catch (e) {
            console.error('[CharactersPanel] 编辑备注失败:', e);
            showToast('编辑失败', 'error');
        }
    };

    /**
     * 重新生成经历
     */
    window.retryExperienceGeneration = async function(experienceId, characterId) {
        if (!experienceId || !characterId) return;
        
        if (typeof ExperienceGenerator === 'undefined') {
            showToast('经历生成器未加载', 'error');
            return;
        }
        
        showToast('⏳ 正在重新生成...', 'info');
        
        try {
            const generator = new ExperienceGenerator({
                onComplete: (result) => {
                    if (result.experiences.length > 0) {
                        showToast(`✅ 已重新生成经历！`, 'success');
                        loadCharacterExperiences(characterId);
                    } else {
                        showToast('💭 未生成新经历', 'info');
                    }
                },
                onError: (error) => {
                    showToast(`❌ 生成失败: ${error.error?.message || '未知错误'}`, 'error');
                }
            });
            
            // 收集上下文
            let dialogueHistory = [];
            if (window.sessionManager) {
                const sessionData = window.sessionManager.getSessionData?.();
                dialogueHistory = sessionData?.messages || [];
            }
            
            const charData = window.currentGameCharacters?.find(c => c._id === characterId || c.id === characterId);
            
            await generator.regenerate(experienceId, {
                characterId,
                characterName: charData?.name || '角色',
                dialogueHistory,
                characterState: window.sessionManager?.getCharacterState?.() || {}
            });
            
        } catch (error) {
            console.error('[CharactersPanel] 重新生成失败:', error);
            showToast('重新生成失败', 'error');
        }
    };
    
    // 导出到全局
    // ★A4/P2-1 撤回说明（2026-09-16 · 见 `game-characters-panel.js` 管理按钮处注与施工令 §七）：
    //   本处曾抽出一个 `buildQianlongEditorUrl` 纯函数（可单测的两态拼装），意图给 NPC 入口补
    //   `game=` + `verifySave=1`。**已撤回** —— 该入口 URL 是 **P2-16·D17（雷定音）逐字冻结**的，
    //   改动会让 `playerguard2-p216-template.test.js` T45 与 `playerguard2-player-bead.test.js` T14 双红。
    //   ⇒ 待雷定音后再施工（施工令 §七 A4）。
    window.CharactersPanel = {
        init: initCharactersPanel,
        toggle: toggleCharactersPanel,
        refresh: refreshCharactersPanel,
        loadCharacters: loadCharactersForPanel,
        renderList: renderCharactersList,
        showDetail: showCharacterDetail
    };
})();
