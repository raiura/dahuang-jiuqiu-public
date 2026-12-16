/**
 * 游戏对话模块 (重构版)
 * 处理AI对话生成和消息渲染
 * 
 * 架构: 后端主导模式
 * - 前端只负责: 收集最小参数 → 调用后端API → 渲染UI
 * - 后端负责: 构建提示词 → 调用AI → 解析响应 → 返回结构化数据
 * 
 * 修复记录:
 * 2026-04-08: 集成 SessionManager，修复数据持久化问题
 *   - P0-1: 对话历史丢失
 *   - P0-2: 角色状态丢失
 *   - P0-3: 当前角色丢失
 * 
 * 2026-04-08: 集成 SaveManager，完成存档系统
 *   - P1-1: 存档API未实现
 *   - P1-2: 缺少存档UI
 *   - P1-3: 无自动存档
 */

// 对话历史 - 使用 window 对象避免声明冲突
window.chatHistory = window.chatHistory || [];
window.currentCharacter = window.currentCharacter || null;
// 本地引用
let chatHistory = window.chatHistory;
let currentCharacter = window.currentCharacter;

// SessionManager 实例
let sessionManager = null;

// API基础URL - 使用已有的 window.API_BASE（由 game-config.js 定义）
// 如果未定义，则使用默认值
const API_BASE_URL = window.API_BASE || (window.location.origin + '/api');

/**
 * 获取认证头部
 */

/**
 * 初始化对话模块
 * @param {Object} options - 配置选项
 */
function initDialogueModule(options = {}) {
    console.log('[initDialogueModule] 初始化对话模块');
    
    // 获取或创建 SessionManager 实例
    sessionManager = window.sessionManager;
    
    if (!sessionManager) {
        console.warn('[initDialogueModule] SessionManager 未加载');
        return false;
    }
    
    // 初始化 SessionManager
    const restored = sessionManager.init({
        gameId: options.gameId,
        saveId: options.saveId,
        characterId: options.characterId,
        userId: options.userId
    });
    
    // 如果成功恢复会话，渲染历史记录
    if (restored) {
        console.log('[initDialogueModule] 恢复历史会话');
        restoreChatHistory();
    }
    
    return restored;
}

/**
 * 生成AI回复 (后端主导模式)
 * 
 * 流程:
 * 1. 收集最小必要参数
 * 2. 调用后端 /api/dialogues
 * 3. 解析响应并渲染UI
 * 4. 保存到 SessionManager (修复数据持久化问题)
 */
/**
 * 从 localStorage 加载 AI 设置
 */
function loadAISettingsFromStorage() {
    try {
        // v2.0: 优先读取新标准格式
        let raw = localStorage.getItem('galgame_ai_settings_v2');
        let source = 'v2';
        
        // 后备：读取旧格式
        if (!raw) {
            raw = localStorage.getItem('galgame_ai_settings');
            source = 'legacy';
        }
        
        if (!raw) return null;
        
        const config = JSON.parse(raw);
        
        // v2.0: 使用标准格式转换（优先）
        if (window.AIConfigStandard) {
            const normalized = window.AIConfigStandard.normalize(config);
            console.log('[AI配置] 已标准化为 v2.0 (来源:', source + '):', normalized.version);
            return normalized;
        }
        
        // v1.x 后备：旧格式转换（保持兼容，AIConfigStandard 未加载时回退）
        return _loadAISettingsLegacy(config);
        
    } catch (e) {
        console.error('[AI配置] 加载失败:', e);
        return null;
    }
}

/**
 * v1.x 旧格式转换（后备兼容）
 * @private
 */
function _loadAISettingsLegacy(config) {
    // 检测并转换嵌套结构
    const isNested = typeof config.model === 'object' && config.model !== null &&
                     (typeof config.connection === 'object' || typeof config.generation === 'object');
    
    if (isNested) {
        const conn = config.connection || {};
        const model = config.model || {};
        const gen = config.generation || {};
        const stream = config.streaming || {};
        const cot = config.chainOfThought || {};
        
        return {
            provider: model.provider || conn.provider || '',
            model: model.name || '',
            apiKey: model.apiKey || conn.apiKey || '',
            apiUrl: model.baseUrl || conn.baseUrl || model.endpoint || '',
            customModel: model.customModelName || model.customModel || '',
            temperature: parseFloat(gen.temperature) || 0.7,
            maxTokens: parseInt(gen.maxTokens) || 2000,
            topP: parseFloat(gen.topP) || 0.9,
            frequencyPenalty: parseFloat(gen.frequencyPenalty) || 0,
            presencePenalty: parseFloat(gen.presencePenalty) || 0,
            streaming: stream.enabled !== undefined ? !!stream.enabled : true,
            thinkChain: cot.enabled !== undefined ? !!cot.enabled : false
        };
    } else if (config.parameters && typeof config.parameters === 'object') {
        return {
            provider: config.provider || '',
            model: config.modelName || config.model || '',
            apiKey: config.apiKey || '',
            apiUrl: config.apiUrl || config.baseUrl || '',
            customModel: config.customModel || '',
            temperature: parseFloat(config.parameters.temperature) || parseFloat(config.temperature) || 0.7,
            maxTokens: parseInt(config.parameters.maxTokens) || parseInt(config.maxTokens) || 2000,
            topP: parseFloat(config.parameters.topP) || parseFloat(config.topP) || 0.9,
            frequencyPenalty: parseFloat(config.parameters.frequencyPenalty) || parseFloat(config.frequencyPenalty) || 0,
            presencePenalty: parseFloat(config.parameters.presencePenalty) || parseFloat(config.presencePenalty) || 0,
            streaming: config.streaming !== undefined ? !!config.streaming : true,
            thinkChain: config.thinkChain !== undefined ? !!config.thinkChain : false
        };
    }
    
    // 严格检查扁平结构字段
    const required = ['provider', 'model', 'apiKey', 'apiUrl'];
    const missing = required.filter(k => !config[k]);
    
    if (missing.length > 0) {
        console.error('[AI配置] 缺少字段:', missing, '当前配置:', config);
        return null;
    }
    
    return config;
}


async function generateAIResponse(userMessage) {
    console.log('[generateAIResponse] 开始生成AI回复:', userMessage);
    
    // 1. 读取配置
    const aiConfig = loadAISettingsFromStorage();
    if (!aiConfig) {
        throw new Error('AI 配置未设置');
    }
    
    // 2. 发送请求
    const saveId = localStorage.getItem('galgame_current_save_id') || '';
    
    // v2.0: 使用标准格式构建请求体
    let requestBody;
    if (window.AIConfigStandard && aiConfig) {
        requestBody = window.AIConfigStandard.buildRequestPayload(
            aiConfig,
            'dialogue',
            { message: userMessage, characterId: currentCharacter?.id || 'default', gameId: currentWorld?._id || 'default', saveId }
        );
    } else {
        // 后备兼容
        requestBody = {
            message: userMessage,
            characterId: currentCharacter?.id || 'default',
            gameId: currentWorld?._id || 'default',
            saveId: saveId,
            aiSettings: aiConfig
        };
    }
    
    // v2.0: 使用 AIRouter 支持自动重试和fallback
    let result;
    if (window.AIRouter) {
        const router = new window.AIRouter({ endpoint: '/dialogues' });
        const fallbackPayload = window.AIConfigStandard?.buildFallbackPayload?.(requestBody);
        result = await router.send(requestBody, { fallbackPayload });
    } else {
        const response = await fetch(`${API_BASE_URL}/dialogues`, {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify(requestBody)
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        result = await response.json();
    }
    
    console.log('[generateAIResponse] 后端响应:', result);
    
    // 4. 解包嵌套数据（关键！）
    let dialogueData = result.data;
    let responseMeta = result.data;
    
    // 如果 data 是对象且包含 data 数组，解包
    if (dialogueData && !Array.isArray(dialogueData)) {
        if (Array.isArray(dialogueData.data)) {
            dialogueData = dialogueData.data;
        }
    }
    
    console.log('[generateAIResponse] 解包后的对话数据:', dialogueData);
    
    // 5. 提取 worldState（在 if 块外声明，供多处使用）
    const worldState = result.worldState || responseMeta?.worldState || result.data?.worldState;

    // === VRC StateStore 接入 ===
    // 在渲染UI之前，先应用VRC数据
    if (window.VRCStateStore) {
        const aiRawText = result.debug?.rawResponse || result.debug?.prompt || '';
        window.VRCStateStore.ingest(result, aiRawText, currentCharacter?.id || currentCharacter?._id, {
            scene: worldState?.location || result.worldState?.location || '',
            emotion: '',
            action: ''
        });
    }

    // 6. 渲染到UI
    if (Array.isArray(dialogueData)) {
        // 调用原有的渲染函数
        displayParsedContent(dialogueData);
        
        // 同时更新角色状态（如果有）
        // commands 已由 VRCStateStore 处理，此处保留兼容
        const commands = responseMeta?.commands || result.data?.commands;
        if (commands && !window.VRCStateStore?.state?.vrc) {
            // 仅在VRC缺失时调用旧逻辑
            updateCharacterStatsUI(commands);
        }
        
        // v2.0: 保存当前上下文珠子到 MemoryPanel（纯本地）
        const userMsg = dialogueData.find(d => d.role === 'user' || d.type === 'user')?.content || '';
        const aiMsg = dialogueData.filter(d => d.role === 'ai' || d.type === 'ai' || (d.type && d.type !== 'user' && d.type !== '旁白')).map(d => d.content).join('\n');
        
        if (window.MemoryPanel && window.MemoryPanel.add && (userMsg || aiMsg)) {
            try {
                window.MemoryPanel.add(userMsg, aiMsg, worldState);
                console.log('[generateAIResponse] 当前上下文珠子已保存');
            } catch (e) {
                console.warn('[generateAIResponse] 保存当前上下文珠子失败:', e);
            }
        }
    }
    
    // 6.5 更新信息面板（时间/地点/氛围）
    if (worldState && worldState.gameTime) {
        updateInfoPanelFromWorldState(worldState);
    }
    
    // 6.6 存储调试信息（供调试面板使用）
    const debugInfo = result.debug || responseMeta?.debug || result.data?.debug;
    if (debugInfo) {
        window._lastDialogueDebug = debugInfo;
        window.dispatchEvent(new CustomEvent('dialogueDebugUpdated', { detail: debugInfo }));
    }
    
    // 7. 触发经历生成（v2.0：异步，不阻塞主流程）
    if (typeof ExperienceGenerator !== 'undefined') {
        setTimeout(() => {
            triggerExperienceGeneration();
        }, 500); // 延迟500ms，等UI渲染完成
    }

    // 8. 检查自动存档
    checkAutoSave();

    return result;
}


/**
 * 显示解析后的内容
 * 
 * 后端已经解析好的结构化数据:
 * [
 *   { type: "旁白", content: "..." },
 *   { type: "林婉", content: "..." }
 * ]
 */
function displayParsedContent(data) {
    console.log('[displayParsedContent] 收到数据:', data);
    console.log('[displayParsedContent] window.playDialogueSequence exists:', typeof window.playDialogueSequence === 'function');
    
    // 使用 Galgame 视觉小说对话框逐句显示
    if (typeof window.playDialogueSequence === 'function') {
        window.playDialogueSequence(data);
    } else {
        // 降级：直接显示最后一句
        const lastPart = data[data.length - 1];
        const displayText = lastPart.content || lastPart.text || '（内容为空）';
        const speaker = lastPart.type === '旁白' ? '旁白' : (lastPart.type || '旁白');
        updateChatDisplay(speaker, displayText);
    }
    
    // 保存所有对话到 SessionManager 和本地记录
    for (const part of data) {
        const { type, content, text } = part;
        const displayText = content || text || '（内容为空）';
        
        if (type === '旁白') {
            if (sessionManager) {
                sessionManager.addMessage({
                    role: 'narration',
                    content: displayText
                });
            }
        } else {
            if (sessionManager) {
                sessionManager.addMessage({
                    role: 'ai',
                    content: displayText,
                    character: type
                });
            }
            
            // 高亮对应角色立绘
            highlightCharacter(type);
        }
    }
}

/**
 * 更新角色状态UI（好感度/信任度/心情）
 */
function updateCharacterStatsUI(commands) {
    if (!commands) return;
    
    const { favorDelta, trustDelta, newMood } = commands;
    
    console.log('[updateCharacterStatsUI] 更新状态:', commands);
    
    // 更新好感度显示
    if (favorDelta !== 0 && typeof window.updateFavorDisplay === 'function') {
        window.updateFavorDisplay(favorDelta);
    }
    
    // 更新信任度显示
    if (trustDelta !== 0 && typeof window.updateTrustDisplay === 'function') {
        window.updateTrustDisplay(trustDelta);
    }
    
    // 更新心情显示
    if (newMood && typeof window.updateMoodDisplay === 'function') {
        window.updateMoodDisplay(newMood);
    }
    
    // 触发状态更新事件
    window.dispatchEvent(new CustomEvent('characterStatsUpdated', {
        detail: { favorDelta, trustDelta, newMood }
    }));
    
    // 保存到 SessionManager (修复数据持久化问题)
    if (sessionManager) {
        // v2.0: 先读取变化前的绝对值，再更新状态
        const stateBefore = sessionManager.getCharacterState ? sessionManager.getCharacterState() : {};
        
        sessionManager.updateCharacterState({
            favor: favorDelta || 0,
            trust: trustDelta || 0,
            mood: newMood || null
        });
        
        // v2.2 FIX: 同时更新存档级 characterStates，确保角色栏读取到最新值
        const saveId = localStorage.getItem('galgame_current_save_id');
        const characterId = sessionManager.characterId;
        if (saveId && characterId && window.saveStateBridge) {
            try {
                const key = window.saveStateBridge.getStorageKeys().characterStates(saveId);
                const raw = localStorage.getItem(key);
                const states = raw ? JSON.parse(raw) : {};
                const currentState = states[characterId] || {};
                const newFavor = stateBefore.favor !== undefined
                    ? Math.max(0, Math.min(100, stateBefore.favor + (favorDelta || 0)))
                    : (currentState.favor ?? 50);
                const newTrust = stateBefore.trust !== undefined
                    ? Math.max(0, Math.min(100, stateBefore.trust + (trustDelta || 0)))
                    : (currentState.trust ?? 50);
                states[characterId] = {
                    ...currentState,
                    name: states[characterId]?.name || window.currentCharacter?.name || '',
                    favor: newFavor,
                    trust: newTrust,
                    mood: newMood || currentState.mood || stateBefore.mood || '平静',
                    lastUpdated: new Date().toISOString()
                };
                localStorage.setItem(key, JSON.stringify(states));
                console.log('[updateCharacterStatsUI] 已同步存档级角色状态:', characterId, { favor: newFavor, trust: newTrust, mood: states[characterId].mood });
            } catch (e) {
                console.warn('[updateCharacterStatsUI] 同步存档级角色状态失败:', e);
            }
        }
        
        // v2.0: 记录关系时间线事件（带变化前绝对值，用于绘制曲线）
        recordRelationshipEvent(sessionManager.characterId, {
            favorDelta: favorDelta || 0,
            trustDelta: trustDelta || 0,
            newMood: newMood || null,
            favorBefore: stateBefore.favor ?? 50,
            trustBefore: stateBefore.trust ?? 50
        });
    }
}

/**
 * 记录关系时间线事件
 */
function recordRelationshipEvent(characterId, changes) {
    if (!characterId) return;
    const saveId = localStorage.getItem('galgame_current_save_id') || 'default';
    const key = `galgame_save_${saveId}_timeline_${characterId}`;
    
    try {
        const raw = localStorage.getItem(key);
        const timeline = raw ? JSON.parse(raw) : [];
        
        const event = {
            id: `rel_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
            timestamp: new Date().toISOString(),
            type: changes.favorDelta !== 0 ? 'favor_change' : changes.trustDelta !== 0 ? 'trust_change' : 'mood_change',
            favorDelta: changes.favorDelta,
            trustDelta: changes.trustDelta,
            newMood: changes.newMood,
            source: 'dialogue'
        };
        
        timeline.push(event);
        // 限制最大记录数
        if (timeline.length > 100) {
            timeline.splice(0, timeline.length - 100);
        }
        
        localStorage.setItem(key, JSON.stringify(timeline));
        console.log('[RelationshipTimeline] 记录事件:', event);
    } catch (e) {
        console.warn('[RelationshipTimeline] 记录失败:', e);
    }
}

/**
 * 高亮当前发言角色
 */
function highlightCharacter(characterName) {
    if (typeof window.highlightCharacterSprite === 'function') {
        window.highlightCharacterSprite(characterName);
    }
}

/**
 * 显示/隐藏加载状态
 */
function showLoadingState(show) {
    const indicator = document.getElementById('loadingIndicator');
    if (indicator) {
        indicator.style.display = show ? 'block' : 'none';
    }
    
    // 禁用/启用输入框
    const input = document.getElementById('userInput');
    if (input) {
        input.disabled = show;
    }
    
    const sendBtn = document.getElementById('sendBtn');
    if (sendBtn) {
        sendBtn.disabled = show;
    }
}

/**
 * 添加消息到对话历史
 */
function addMessageToChat(role, text, options = {}) {
    const message = {
        role,
        text,
        timestamp: new Date().toISOString(),
        ...options
    };
    
    chatHistory.push(message);
    renderMessage(message);
    
    return message;
}

/**
 * 渲染消息到UI
 */
function renderMessage(message) {
    const container = document.getElementById('chatContainer');
    if (!container) {
        // 如果 chatContainer 不存在，使用视觉小说对话框
        if (typeof window.updateChatDisplay === 'function') {
            const speaker = message.role === 'user' ? 'You' : 
                           message.role === '旁白' ? '旁白' : 
                           message.character || 'AI';
            window.updateChatDisplay(speaker, message.text);
        }
        return;
    }
    
    const isUser = message.role === 'user';
    const isNarration = message.role === '旁白';
    const div = document.createElement('div');
    
    if (isUser) {
        // 用户消息
        div.className = 'chat-message user';
        div.innerHTML = `
            <div class="message-content">${escapeHtml(message.text)}</div>
        `;
    } else if (isNarration) {
        // 旁白
        div.className = 'chat-message narration';
        div.innerHTML = `
            <div class="message-content narration-text">${escapeHtml(message.text)}</div>
        `;
    } else {
        // AI角色消息
        const characterName = message.character || currentCharacter?.name || 'AI';
        const characterColor = currentCharacter?.visual?.color || '#8a6d3b';
        
        div.className = 'chat-message ai';
        div.innerHTML = `
            <div class="message-avatar" style="background: ${characterColor}">
                ${characterName.charAt(0)}
            </div>
            <div class="message-content">
                <div class="message-sender">${escapeHtml(characterName)}</div>
                <div class="message-text">${escapeHtml(message.text)}</div>
            </div>
        `;
    }
    
    container.appendChild(div);
    container.scrollTop = container.scrollHeight;
}

/**
 * HTML转义
 */
function escapeHtml(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

/**
 * 清空对话历史
 */
function clearChatHistory() {
    chatHistory = [];
    const container = document.getElementById('chatContainer');
    if (container) {
        container.innerHTML = '';
    }
    
    // 清空 SessionManager
    if (sessionManager) {
        sessionManager.clear(true); // 保留角色信息
    }
}

/**
 * 设置当前角色
 */
function setCurrentCharacter(character) {
    currentCharacter = character;
    console.log('[setCurrentCharacter] 当前角色:', character?.name);
    
    // 保存到 SessionManager (修复数据持久化问题)
    // v2.1 FIX: 先从存档读取现有状态，避免 settings 初始值覆盖玩家积累的好感度/信任度
    if (sessionManager && character) {
        const cid = character.id || character._id;
        
        // 1. 尝试从存档级 localStorage 读取已有状态
        let savedState = {};
        const saveId = localStorage.getItem('galgame_current_save_id');
        if (saveId) {
            try {
                const key = `galgame_save_${saveId}_characterStates`;
                const data = localStorage.getItem(key);
                if (data) {
                    const states = JSON.parse(data);
                    savedState = states[cid] || {};
                }
            } catch (e) {
                console.warn('[setCurrentCharacter] 读取存档状态失败:', e);
            }
        }
        
        // 2. 回退优先级：存档状态 > SessionManager现有状态 > 模板初始值
        const sessionState = sessionManager.getCharacterState?.() || {};
        const favor = savedState.favor ?? sessionState.favor ?? character.initialState?.favor ?? character.favor ?? 50;
        const trust = savedState.trust ?? sessionState.trust ?? character.initialState?.trust ?? character.trust ?? 50;
        const mood = savedState.mood ?? sessionState.mood ?? character.initialState?.mood ?? character.mood ?? character.stats?.mood ?? '平静';
        
        sessionManager.setCharacter({
            id: cid,
            name: character.name,
            state: { favor, trust, mood }
        });
        
        console.log(`[setCurrentCharacter] 状态恢复: favor=${favor}, trust=${trust}, mood=${mood}, source=${savedState.favor !== undefined ? 'saved' : (sessionState.favor !== undefined ? 'session' : 'template')}`);
    }
    
    // 同时保存到 localStorage (向后兼容)
    if (character && character.id) {
        localStorage.setItem('galgame_current_character_id', character.id);
    }
}

/**
 * 获取对话历史
 */
function getChatHistory() {
    return [...chatHistory];
}

/**
 * 恢复历史会话记录
 */
function restoreChatHistory() {
    if (!sessionManager) return;
    
    const history = sessionManager.getChatHistory();
    console.log('[restoreChatHistory] 恢复历史记录:', history.length, '条');
    
    // 清空当前显示
    const container = document.getElementById('chatContainer');
    if (container) {
        container.innerHTML = '';
    }
    chatHistory = [];
    
    // 渲染历史记录
    for (const record of history) {
        // 转换存储格式为渲染格式
        let message = {
            role: record.role,
            text: record.content,
            timestamp: record.timestamp
        };
        
        if (record.role === 'ai' && record.character) {
            message.character = record.character;
        }
        
        // 添加到内存历史
        chatHistory.push(message);
        
        // 渲染到UI
        renderMessage(message);
    }
    
    // 恢复角色状态显示
    const state = sessionManager.getCharacterState();
    console.log('[restoreChatHistory] 恢复角色状态:', state);
    
    if (state) {
        // 更新好感度显示
        if (typeof window.updateFavorDisplay === 'function' && state.favor !== undefined) {
            window.updateFavorDisplay(state.favor - 50, true); // true表示绝对值
        }
        
        // 更新信任度显示
        if (typeof window.updateTrustDisplay === 'function' && state.trust !== undefined) {
            window.updateTrustDisplay(state.trust - 50, true);
        }
        
        // 更新心情显示
        if (typeof window.updateMoodDisplay === 'function' && state.mood) {
            window.updateMoodDisplay(state.mood);
        }
    }
}

/**
 * 获取当前会话统计
 */
function getSessionStats() {
    if (!sessionManager) return null;
    return sessionManager.getSessionData();
}

/**
 * 检查自动存档
 * 每5轮对话自动创建存档
 */
function checkAutoSave() {
    const turnCount = chatHistory.length;
    
    if (window.saveManager && turnCount > 0 && turnCount % 5 === 0) {
        console.log('[checkAutoSave] 触发自动存档，轮数:', turnCount);
        
        window.saveManager.checkAutoSave(turnCount).then(autoSave => {
            if (autoSave) {
                console.log('[checkAutoSave] 自动存档已创建:', autoSave.name);
                
                // 可选：显示提示
                if (typeof showToast === 'function') {
                    showToast(`已自动存档 (${turnCount}轮)`, 'info');
                }
            }
        }).catch(error => {
            console.error('[checkAutoSave] 自动存档失败:', error);
        });
    }
}

/**
 * 触发经历生成（v2.0）
 * 在每轮对话完成后异步调用，不阻塞主流程
 */
async function triggerExperienceGeneration() {
    try {
        if (typeof ExperienceGeneratorUtils === 'undefined') {
            console.log('[ExperienceGen] 经历生成器未加载，跳过');
            return;
        }

        const saveId = localStorage.getItem('galgame_current_save_id');
        if (!saveId) return;

        // 收集对话历史
        let dialogueHistory = [];
        if (sessionManager) {
            const sessionData = sessionManager.getSessionData?.();
            dialogueHistory = sessionData?.messages || [];
        }
        // 后备：从内存历史
        if (dialogueHistory.length === 0) {
            dialogueHistory = chatHistory.map(m => ({
                role: m.role,
                content: m.text || m.content,
                character: m.character
            }));
        }

        // 获取角色信息
        const characterId = currentCharacter?.id || currentCharacter?._id || 'default';
        const characterName = currentCharacter?.name || '角色';
        
        // 获取角色状态
        let characterState = {};
        if (sessionManager) {
            characterState = sessionManager.getCharacterState?.() || {};
        }

        // 获取世界观上下文
        let worldContext = '';
        if (window.currentWorld) {
            worldContext = `${window.currentWorld.name || ''} - ${window.currentWorld.description || ''}`;
        }

        // v2.5: 获取当前时空信息
        let gameTime = '';
        let currentLocation = '';
        try {
            // v2.6-fix: 优先从 galgame_save_${saveId} 读取，回退到 galgame_current_save
            let ws = null;
            const saveKey = `galgame_save_${saveId}`;
            const saveRaw = localStorage.getItem(saveKey);
            if (saveRaw) {
                const saveData = JSON.parse(saveRaw);
                ws = saveData.data?.worldState || saveData.worldState;
            }
            if (!ws) {
                const currentSaveRaw = localStorage.getItem('galgame_current_save');
                if (currentSaveRaw) {
                    const currentSaveData = JSON.parse(currentSaveRaw);
                    ws = currentSaveData.data?.worldState || currentSaveData.worldState;
                }
            }
            if (ws?.gameTime) {
                const gt = ws.gameTime;
                gameTime = typeof SceneRenderer !== 'undefined' && SceneRenderer.formatGameTime
                    ? SceneRenderer.formatGameTime(gt)
                    : `${gt.year || '?'}年${gt.month || '?'}月${gt.day || '?'}日${gt.hourName || (gt.hour !== undefined ? gt.hour + '时' : '')}`;
            }
            if (ws?.currentLocation) {
                // GW-013 工序4/消费暗卫：展示名解析（拼音 sceneId 永不进经历生成 Prompt）
                const locId = typeof ws.currentLocation === 'string' ? ws.currentLocation : (ws.currentLocation.sceneId || '');
                const gid = window.currentWorld?._id || window.gameId || null;
                const resolved = (typeof ws.currentLocation === 'object' && ws.currentLocation.sceneName)
                    || (window.SceneDisplayResolver ? await window.SceneDisplayResolver.resolve(gid, locId) : null);
                currentLocation = resolved ? `地点：${resolved}` : '';
            }
        } catch (e) {
            console.warn('[ExperienceGen] 获取时空信息失败:', e);
        }

        const settings = ExperienceGeneratorUtils.loadExperienceSettings();
        
        // 检查是否应该触发
        if (!ExperienceGeneratorUtils.shouldTriggerGeneration(dialogueHistory, settings, 0)) {
            return;
        }

        // prompt 模式：显示确认提示
        if (settings.mode === 'prompt' && settings.showGenerationToast) {
            ExperienceGeneratorUtils.showExperienceGenerationPrompt(
                new ExperienceGenerator({ settings }),
                dialogueHistory,
                { characterId, characterName, characterState, worldContext, gameTime, currentLocation }
            );
            return;
        }

        // auto 模式：直接生成
        const generator = new ExperienceGenerator({
            settings,
            onComplete: (result) => {
                if (result.experiences.length > 0 && settings.showGenerationToast) {
                    if (typeof showToast === 'function') {
                        showToast(`✨ 已为"${characterName}"生成 ${result.experiences.length} 条新经历！`, 'success');
                    }
                }
            },
            onError: (error) => {
                console.error('[ExperienceGen] 生成失败:', error);
            }
        });

        await generator.generate({
            characterId,
            characterName,
            dialogueHistory,
            characterState,
            worldContext,
            gameTime,
            currentLocation
        });

    } catch (error) {
        console.error('[ExperienceGen] 触发经历生成失败:', error);
    }
}

/**
 * 根据 worldState 更新左上角信息面板
 */
function updateInfoPanelFromWorldState(worldState) {
    if (!worldState) return;
    
    const { gameTime, location, atmosphere } = worldState;
    
    if (location) {
        const infoLoc = document.getElementById('info-location');
        if (infoLoc) infoLoc.textContent = '📍 ' + location;
    }
    
    if (gameTime) {
        const infoTime = document.getElementById('info-datetime');
        if (infoTime) {
            const timeStr = typeof SceneRenderer !== 'undefined' && SceneRenderer.formatGameTime
                ? SceneRenderer.formatGameTime(gameTime)
                : `${gameTime.year}年${gameTime.month}月${gameTime.day}日 ${gameTime.hour}时`;
            infoTime.textContent = '🕐 ' + timeStr;
        }
    }
    
    if (atmosphere) {
        const infoAtm = document.getElementById('info-atmosphere');
        if (infoAtm) infoAtm.textContent = atmosphere;
    }
    
    console.log('[updateInfoPanelFromWorldState] 信息面板已更新:', { location, gameTime, atmosphere });
}

// 导出到全局
if (typeof window !== 'undefined') {
    // 如果已存在，合并而不是覆盖
    window.chatHistory = window.chatHistory || chatHistory;
    window.currentCharacter = window.currentCharacter || currentCharacter;
    window.sessionManager = window.sessionManager || sessionManager;
    window.initDialogueModule = initDialogueModule;
    window.generateAIResponse = generateAIResponse;
    window.addMessageToChat = addMessageToChat;
    window.renderMessage = renderMessage;
    window.triggerExperienceGeneration = triggerExperienceGeneration;
    window.clearChatHistory = clearChatHistory;
    window.setCurrentCharacter = setCurrentCharacter;
    window.getChatHistory = getChatHistory;
    window.displayParsedContent = displayParsedContent;
    window.restoreChatHistory = restoreChatHistory;
    window.getSessionStats = getSessionStats;
    window.checkAutoSave = checkAutoSave;
    window.updateInfoPanelFromWorldState = updateInfoPanelFromWorldState;
}
