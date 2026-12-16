/**
 * game-main.js - 游戏主模块
 * 
 * 此文件现在作为游戏模块的协调器，实际功能已从独立模块加载：
 * - game-config.js: 配置和常量
 * - game-api.js: API 调用
 * - game-emotion.js: 情感系统
 * - game-characters-panel.js: 角色栏面板 (CharactersPanel)
 * - game-memory-panel.js: 记忆库面板 (MemoryPanel)
 * - game-user-settings.js: 用户设置 (UserSettings)
 * - game-save-panel.js: 存档面板 (SavePanel)
 * - game-worldbook-integration.js: 世界书集成
 * - game-dialogue.js: 对话系统
 */

(function() {
    'use strict';

    // ==================== 游戏状态 ====================
    const gameState = {
        isPlaying: false,
        currentScene: null,
        dialogueHistory: [],
        currentSaveId: null,
        dialogueQueue: [],
        isDisplayingSequence: false,
        isTyping: false,
        typewriterInterval: null,
        historyPlaybackMode: false,
        historyPlaybackIndex: -1
    };

    // ==================== 初始化 ====================
    document.addEventListener('DOMContentLoaded', async () => {
        console.log('[GameMain] 游戏初始化开始...');
        
        // 显示加载进度
        showLoadingProgress(10);
        
        // 检查认证
        if (!checkAuthentication()) {
            return;
        }
        showLoadingProgress(30);
        
        // 加载世界配置
        await loadWorldConfig();
        showLoadingProgress(50);
        
        // 加载角色数据
        if (typeof initCharacterData === 'function') {
            await initCharacterData();
        }
        showLoadingProgress(55);
        
        // 初始化世界书系统
        if (typeof initWorldbookSystem === 'function') {
            await initWorldbookSystem();
        }
        showLoadingProgress(60);
        
        // 初始化CG系统
        if (window.CGSystem && typeof window.CGSystem.init === 'function') {
            window.CGSystem.init(window.currentWorld?._id).catch(e => {
                console.warn('[GameMain] CGSystem 初始化失败:', e);
            });
        }
        showLoadingProgress(65);
        
        // 初始化 VRC StateStore（在对话模块之前）
        if (window.VRCStateStore) {
            window.VRCStateStore.init();
        }
        
        // 初始化对话模块
        if (typeof initDialogueModule === 'function') {
            initDialogueModule({
                gameId: window.currentWorld?._id,
                saveId: localStorage.getItem('galgame_current_save_id'),
                userId: getCurrentUser()?.id
            });
        }
        showLoadingProgress(70);
        
        // 初始化角色栏面板
        if (window.CharactersPanel) {
            window.CharactersPanel.init();
        }
        showLoadingProgress(80);
        
        // 初始化用户设置（先同步后端，再加载本地缓存）
        if (window.UserSettings) {
            window.UserSettings.load();
            if (window.UserSettings.sync) {
                window.UserSettings.sync().catch(e => console.warn('[GameMain] 同步用户设置失败:', e));
            }
        }
        showLoadingProgress(90);
        
        // 初始化存档面板
        if (window.SavePanel) {
            window.SavePanel.init();
        }
        showLoadingProgress(95);
        
        // 加载并显示当前存档信息
        loadCurrentSaveInfo();
        
        // 隐藏加载屏幕
        setTimeout(() => {
            const loadingScreen = document.getElementById('loading-screen');
            if (loadingScreen) {
                loadingScreen.style.opacity = '0';
                setTimeout(() => loadingScreen.style.display = 'none', 500);
            }
        }, 500);
        
        // 绑定游戏事件
        bindGameEvents();
        
        console.log('[GameMain] 游戏初始化完成');
    });

    // ==================== 认证检查 ====================
    function checkAuthentication() {
        const token = localStorage.getItem('galgame_token');
        if (!token) {
            window.location.href = 'login.html';
            return false;
        }
        return true;
    }

    function getCurrentUser() {
        const userStr = localStorage.getItem('galgame_user');
        return userStr ? JSON.parse(userStr) : null;
    }

    // ==================== 加载进度 ====================
    function showLoadingProgress(progress) {
        const progressBar = document.getElementById('loading-progress');
        if (progressBar) {
            progressBar.style.width = `${progress}%`;
        }
    }

    // ==================== 存档信息显示 ====================
    async function loadCurrentSaveInfo() {
        const saveInfoEl = document.getElementById('current-save-info');
        const saveNameEl = document.getElementById('current-save-name');
        if (!saveInfoEl || !saveNameEl) return;

        const saveId = localStorage.getItem('galgame_current_save_id');
        if (!saveId) {
            console.warn('[GameMain] 未找到当前存档ID');
            return;
        }

        // 1. 尝试从 localStorage 读取缓存（验证 saveId 匹配）
        let cachedName = null;
        try {
            const cachedSave = localStorage.getItem('galgame_current_save');
            if (cachedSave) {
                const saveData = JSON.parse(cachedSave);
                if (saveData.name && (saveData._id === saveId || saveData.id === saveId)) {
                    cachedName = saveData.name;
                }
            }
        } catch (e) {
            console.warn('[GameMain] 读取 localStorage 存档信息失败:', e);
        }

        // 2. 尝试从后端 API 加载（始终刷新，确保名称最新）
        try {
            const response = await fetch(`${window.API_BASE || (window.location.origin + '/api')}/user/saves/${saveId}`, {
                headers: {
                    'Authorization': `Bearer ${localStorage.getItem('galgame_token')}`,
                    'Content-Type': 'application/json'
                }
            });
            const result = await response.json();
            if (result.success && result.data?.name) {
                saveNameEl.textContent = result.data.name;
                saveInfoEl.style.display = 'flex';
                console.log('[GameMain] 显示存档名称:', result.data.name);
                localStorage.setItem('galgame_current_save', JSON.stringify(result.data));
                
                // 初始化信息面板（时间/地点/氛围）
                initInfoPanelFromSave(result.data);
                return;
            }
        } catch (e) {
            console.warn('[GameMain] 从 API 加载存档信息失败:', e);
        }

        // 3. API 失败时使用缓存名称（如果有）
        if (cachedName) {
            saveNameEl.textContent = cachedName;
            saveInfoEl.style.display = 'flex';
            console.log('[GameMain] 显示存档名称 (缓存回退):', cachedName);
        }
    }

    /**
     * 从存档数据初始化左上角信息面板
     */
    async function initInfoPanelFromSave(saveData) {
        try {
            let worldState = saveData?.data?.worldState || saveData?.worldState;
            
            // 如果存档中没有 worldState，从 world-state API 获取
            if (!worldState || !worldState.gameTime) {
                const saveId = saveData?._id || localStorage.getItem('galgame_current_save_id');
                if (saveId) {
                    try {
                        const wsRes = await fetch(
                            `${window.API_BASE || (window.location.origin + '/api')}/user/saves/${saveId}/world-state`,
                            { headers: { 'Authorization': `Bearer ${localStorage.getItem('galgame_token')}` } }
                        );
                        const wsResult = await wsRes.json();
                        if (wsResult.success && wsResult.data) {
                            worldState = wsResult.data;
                            console.log('[initInfoPanelFromSave] 从 world-state API 获取到时空状态');
                        }
                    } catch (e) {
                        console.warn('[initInfoPanelFromSave] world-state API 调用失败:', e);
                    }
                }
            }
            
            if (!worldState || !worldState.gameTime) {
                console.log('[initInfoPanelFromSave] 无法获取 worldState，跳过信息面板初始化');
                return;
            }

            const { gameTime, currentLocation } = worldState;
            
            // 更新地点
            if (currentLocation) {
                const infoLoc = document.getElementById('info-location');
                try {
                    const sceneRes = await fetch(
                        `${window.API_BASE || (window.location.origin + '/api')}/scenes/detail/${encodeURIComponent(currentLocation)}`,
                        { headers: { 'Authorization': `Bearer ${localStorage.getItem('galgame_token')}` } }
                    );
                    const sceneResult = await sceneRes.json();
                    if (sceneResult.success && sceneResult.data?.sceneName) {
                        if (infoLoc) infoLoc.textContent = '📍 ' + sceneResult.data.sceneName;
                    }
                } catch (e) {
                    // GW-013 工序4：解析失败不直显 sceneId 拼音
                    if (infoLoc) infoLoc.textContent = '📍 某处';
                }
            }

            // 更新时间
            if (gameTime) {
                const infoTime = document.getElementById('info-datetime');
                if (infoTime) {
                    const timeStr = typeof SceneRenderer !== 'undefined' && SceneRenderer.formatGameTime
                        ? SceneRenderer.formatGameTime(gameTime)
                        : `${gameTime.year}年${gameTime.month}月${gameTime.day}日 ${gameTime.hour}时`;
                    infoTime.textContent = '🕐 ' + timeStr;
                }
            }

            // 更新氛围（HJVP2.3 Z1 A 类 #4 三统：fetch 带 ?hour= 供后端出值，主读 currentAtmosphere
            // 合成值——TimeEngine 唯一内核直出·前端零复刻连接词；缺失窗口回落 hourlyAtmosphere.default
            // 基调值，只读后端文档字段不拼接、不构成第二真相源，降级语义差异如实存照）
            if (currentLocation && gameTime) {
                try {
                    const sceneRes = await fetch(
                        `${window.API_BASE || (window.location.origin + '/api')}/scenes/detail/${encodeURIComponent(currentLocation)}?hour=${encodeURIComponent(gameTime.hour)}`,
                        { headers: { 'Authorization': `Bearer ${localStorage.getItem('galgame_token')}` } }
                    );
                    const sceneResult = await sceneRes.json();
                    if (sceneResult.success && sceneResult.data) {
                        const scene = sceneResult.data;
                        const infoAtm = document.getElementById('info-atmosphere');
                        if (infoAtm && (scene.currentAtmosphere || scene.hourlyAtmosphere?.default)) {
                            infoAtm.textContent = scene.currentAtmosphere || scene.hourlyAtmosphere.default;
                        }
                    }
                } catch (e) {
                    console.warn('[initInfoPanelFromSave] 获取氛围失败:', e);
                }
            }

            console.log('[initInfoPanelFromSave] 信息面板已初始化');
        } catch (e) {
            console.warn('[initInfoPanelFromSave] 初始化信息面板失败:', e);
        }
    }

    // ==================== 事件绑定 ====================
    function bindGameEvents() {
        // 菜单按钮
        document.getElementById('menu-btn')?.addEventListener('click', () => {
            document.getElementById('game-menu')?.classList.add('show');
        });
        
        // 点击对话框推进对话
        const dialogueBox = document.getElementById('dialogue-box');
        if (dialogueBox) {
            dialogueBox.addEventListener('click', (e) => {
                console.log('[DialogueBox] clicked, queue:', gameState.dialogueQueue.length, 'isDisplaying:', gameState.isDisplayingSequence, 'isTyping:', gameState.isTyping);
                if (gameState.isTyping) {
                    e.preventDefault();
                    e.stopPropagation();
                    skipTypewriter();
                    return;
                }
                if (gameState.historyPlaybackMode) {
                    e.preventDefault();
                    e.stopPropagation();
                    showNextHistoryEntry();
                    return;
                }
                if (gameState.dialogueQueue.length > 0 || gameState.isDisplayingSequence) {
                    e.preventDefault();
                    e.stopPropagation();
                    showNextDialoguePart();
                }
            });
        }
        
        // 空格/回车推进对话
        document.addEventListener('keydown', (e) => {
            if (e.code === 'Space' || e.code === 'Enter') {
                if (gameState.historyPlaybackMode) {
                    e.preventDefault();
                    showNextHistoryEntry();
                    return;
                }
                if (gameState.isDisplayingSequence || gameState.isTyping) {
                    e.preventDefault();
                    showNextDialoguePart();
                }
            }
        });
        
        // 继续游戏
        document.getElementById('continue-btn')?.addEventListener('click', () => {
            document.getElementById('game-menu')?.classList.remove('show');
        });
        
        // 新游戏
        document.getElementById('new-game-btn')?.addEventListener('click', () => {
            if (confirm('开始新游戏将清除当前进度，是否继续？')) {
                startNewGame();
            }
        });
        
        // 返回书店
        document.getElementById('exit-btn')?.addEventListener('click', () => {
            window.location.href = 'index.html';
        });
        
        document.getElementById('back-btn')?.addEventListener('click', () => {
            window.location.href = 'index.html';
        });
        
        // 编辑设定
        document.getElementById('edit-world-btn')?.addEventListener('click', () => {
            const gameId = window.APP_CONFIG?.utils?.getCurrentGameId?.() || 'dahuang';
            if (gameId) {
                window.location.href = `settings.html?id=${gameId}`;
            } else {
                console.warn('[GameMain] 无法获取游戏ID，无法跳转到设置页面');
                alert('请先选择或创建一个游戏世界');
            }
        });
        
        // 世界指南
        document.getElementById('world-guide-btn')?.addEventListener('click', () => {
            const slug = getWorldSlugFromUrl() || 'dahuang';
            window.location.href = `world-entrance.html?gameId=${slug}`;
        });
        
        document.getElementById('world-guide-menu-btn')?.addEventListener('click', () => {
            const slug = getWorldSlugFromUrl() || 'dahuang';
            window.location.href = `world-entrance.html?gameId=${slug}`;
        });
        
        // 切换游戏
        document.getElementById('switch-game-btn')?.addEventListener('click', () => {
            loadGameList();
            document.getElementById('game-list-modal').style.display = 'flex';
        });
        
        // 关闭游戏列表
        document.getElementById('close-game-list')?.addEventListener('click', () => {
            document.getElementById('game-list-modal').style.display = 'none';
        });
        
        // 点击背景关闭游戏列表
        document.getElementById('game-list-modal')?.addEventListener('click', (e) => {
            if (e.target.id === 'game-list-modal') {
                document.getElementById('game-list-modal').style.display = 'none';
            }
        });
        
        // 世界书笔记按钮
        document.getElementById('worldbook-notes-btn')?.addEventListener('click', () => {
            if (window.WorldbookNotesPanel) {
                window.WorldbookNotesPanel.toggle();
            }
        });

        // 关闭世界书笔记面板
        document.getElementById('close-worldbook-notes')?.addEventListener('click', () => {
            if (window.WorldbookNotesPanel) {
                window.WorldbookNotesPanel.close();
            }
        });

        // 世界书笔记恢复所有默认
        document.getElementById('wb-notes-reset-all')?.addEventListener('click', () => {
            if (window.WorldbookNotesPanel) {
                window.WorldbookNotesPanel.resetAll();
            }
        });

        // 用户设置按钮
        document.getElementById('user-settings-btn')?.addEventListener('click', () => {
            if (window.UserSettings) {
                window.UserSettings.open();
            }
        });

        // 关闭用户设置面板
        document.getElementById('close-user-settings')?.addEventListener('click', () => {
            if (window.UserSettings) {
                window.UserSettings.close();
            }
        });
        
        // 点击背景关闭用户设置面板
        document.getElementById('user-settings-panel')?.addEventListener('click', (e) => {
            if (e.target.id === 'user-settings-panel') {
                if (window.UserSettings) {
                    window.UserSettings.close();
                }
            }
        });
        
        // 发送按钮
        const sendBtn = document.getElementById('send-btn');
        const userInput = document.getElementById('user-input');
        
        if (sendBtn) {
            sendBtn.addEventListener('click', () => {
                const text = userInput?.value.trim();
                if (text) {
                    handleChatMessage(text);
                }
            });
        }
        
        if (userInput) {
            userInput.addEventListener('keypress', (e) => {
                if (e.key === 'Enter') {
                    sendBtn?.click();
                }
            });
        }
        
        // 对话log
        document.getElementById('log-btn')?.addEventListener('click', showDialogueLog);
        document.getElementById('close-log')?.addEventListener('click', hideDialogueLog);
        
        // AI回复历史
        document.getElementById('ai-log-btn')?.addEventListener('click', showAiLog);
        document.getElementById('close-ai-log')?.addEventListener('click', hideAiLog);
    }

    // ==================== 游戏控制 ====================
    function startNewGame() {
        // 清空对话历史
        if (typeof clearChatHistory === 'function') {
            clearChatHistory();
        }
        
        // v2.2 FIX: 清除旧的存档运行时状态，确保新游戏从模板初始值开始
        const oldSaveId = window.StateBridge?.getCurrentSaveId?.() || localStorage.getItem('galgame_current_save_id');
        const gameId = window.APP_CONFIG?.utils?.getCurrentGameId?.() || 'dahuang';
        if (oldSaveId) {
            try {
                // 清除存档级角色状态（让新游戏从 settings.html 预设的 initialState 开始）
                localStorage.removeItem(`galgame_save_${oldSaveId}_characterStates`);
                // 清除存档级记忆
                if (gameId) localStorage.removeItem(`galgame_${oldSaveId}_${gameId}_memories`);
                // 清除存档级经历
                localStorage.removeItem(`galgame_save_${oldSaveId}_experiences`);
                // 清除存档级世界书覆盖
                localStorage.removeItem(`galgame_save_${oldSaveId}_worldbooks`);
                // 清除存档级 AI 配置
                localStorage.removeItem(`galgame_save_${oldSaveId}_aiconfig`);
                console.log('[startNewGame] 已清除旧存档运行时状态:', oldSaveId);
            } catch (e) {
                console.warn('[startNewGame] 清除旧存档状态失败:', e);
            }
        }
        
        // 重置当前存档ID（新游戏没有存档，从模板初始值开始）
        localStorage.removeItem('galgame_current_save_id');
        gameState.currentSaveId = null;
        
        // 重置 SessionManager（如果有）
        if (window.sessionManager) {
            window.sessionManager.clear(false); // 不保留角色信息，完全重置
            window.sessionManager.characterId = null;
        }
        
        // 重置当前角色选择
        window.currentCharacter = null;
        window.StateBridge?.setCurrentCharacterId?.(null);
        
        // 重置游戏状态
        gameState.isPlaying = true;
        gameState.currentScene = null;
        gameState.dialogueHistory = [];
        
        // 显示开场白
        if (window.currentWorld?.config?.openingMessage) {
            showOpeningMessage(window.currentWorld.config.openingMessage);
        }
        
        showToast('新游戏开始！', 'success');
    }

    function showOpeningMessage(message) {
        const dialogueBox = document.getElementById('dialogue-box');
        const characterName = document.getElementById('character-name');
        const dialogueText = document.getElementById('dialogue-text');
        
        if (dialogueBox && characterName && dialogueText) {
            dialogueBox.style.display = 'block';
            characterName.textContent = '系统';
            dialogueText.innerHTML = message;
        }
    }

    // ==================== 对话处理 ====================
    async function handleChatMessage(text) {
        if (!text.trim()) return;
        
        // 如果有历史回放在进行中，先退出
        if (gameState.historyPlaybackMode) {
            gameState.historyPlaybackMode = false;
            gameState.historyPlaybackIndex = -1;
            setHistoryPlaybackHint(false);
        }
        
        // 显示用户消息
        updateChatDisplay('You', text);
        
        // 清空输入框
        const userInput = document.getElementById('user-input');
        if (userInput) userInput.value = '';
        
        try {
            // 使用新版对话模块生成AI回复
            if (typeof generateAIResponse === 'function') {
                await generateAIResponse(text);
            }
        } catch (error) {
            console.error('生成AI回复失败:', error);
            // v2.0: 智能错误提示
            let toastMsg = 'AI回复生成失败，请重试';
            const errMsg = error.message || '';
            if (errMsg.includes('401') || errMsg.includes('API密钥') || errMsg.includes('api key')) {
                toastMsg = 'AI配置错误：请检查设置中的API密钥';
            } else if (errMsg.includes('429') || errMsg.includes('rate limit')) {
                toastMsg = '请求过于频繁，请稍后再试';
            } else if (errMsg.includes('模型') || errMsg.includes('model')) {
                toastMsg = 'AI模型配置错误，请检查设置';
            } else if (errMsg.includes('timeout') || errMsg.includes('ETIMEDOUT')) {
                toastMsg = '网络超时，已自动重试。如持续失败请检查网络';
            }
            showToast(toastMsg, 'error');
        }
    }

    function updateChatDisplay(speaker, text, { animate = true, skipLog = false, typewriter = true } = {}) {
        const dialogueText = document.getElementById('dialogue-text');
        const characterName = document.getElementById('character-name');
        const dialogueBox = document.getElementById('dialogue-box');
        
        if (characterName) {
            characterName.textContent = speaker;
            // 角色名颜色
            const nameColor = window.characterColors?.[speaker];
            if (nameColor) {
                characterName.style.color = nameColor;
            } else {
                characterName.style.color = '#ffb347';
            }
        }
        
        if (dialogueText) {
            if (typewriter && animate) {
                startTypewriter(dialogueText, text);
            } else if (animate) {
                stopTypewriter();
                dialogueText.style.opacity = '0';
                dialogueText.innerHTML = escapeHtml(text);
                requestAnimationFrame(() => {
                    dialogueText.style.transition = 'opacity 0.15s ease';
                    dialogueText.style.opacity = '1';
                });
                showNextIndicator(true);
            } else {
                stopTypewriter();
                dialogueText.innerHTML = escapeHtml(text);
                showNextIndicator(true);
            }
        }
        
        if (!skipLog) {
            addToDialogueLog(speaker, text);
        }
        
        if (speaker !== '旁白' && speaker !== 'You' && speaker !== '系统') {
            highlightCharacter(speaker);
        } else {
            resetCharacterHighlight();
        }
    }
    
    function startTypewriter(element, text) {
        stopTypewriter();
        gameState.isTyping = true;
        showNextIndicator(false);
        
        const plainText = text;
        let index = 0;
        element.innerHTML = '';
        element.style.opacity = '1';
        element.style.transition = 'none';
        
        const speed = 32; // ms per char
        
        gameState.typewriterInterval = setInterval(() => {
            if (index >= plainText.length) {
                stopTypewriter();
                return;
            }
            element.innerHTML = escapeHtml(plainText.slice(0, index + 1));
            index++;
        }, speed);
    }
    
    function stopTypewriter() {
        if (gameState.typewriterInterval) {
            clearInterval(gameState.typewriterInterval);
            gameState.typewriterInterval = null;
        }
        gameState.isTyping = false;
        
        // 确保完整文本显示
        const dialogueText = document.getElementById('dialogue-text');
        if (dialogueText && dialogueText.innerHTML) {
            const currentText = dialogueText.textContent || '';
            // 不需要在这里修改，因为skipTypewriter会在推进时处理
        }
        
        showNextIndicator(true);
    }
    
    function skipTypewriter() {
        if (!gameState.isTyping) return false;
        stopTypewriter();
        const dialogueText = document.getElementById('dialogue-text');
        // 找到当前speaker对应的最后一条历史记录或队列中的当前文本
        // 由于dialogueText只保存了部分文本，我们需要从dialogueHistory最后一条恢复完整文本
        const lastEntry = gameState.dialogueHistory[gameState.dialogueHistory.length - 1];
        if (lastEntry && dialogueText) {
            dialogueText.innerHTML = escapeHtml(lastEntry.text);
        }
        showNextIndicator(true);
        return true;
    }
    
    function showNextIndicator(show) {
        const indicator = document.getElementById('dialogue-next-indicator');
        if (indicator) {
            indicator.classList.toggle('show', show);
        }
    }
    
    /**
     * 播放对话序列（Galgame 逐句显示）
     */
    function playDialogueSequence(parts) {
        console.log('[playDialogueSequence] called with', parts);
        if (!Array.isArray(parts) || parts.length === 0) return;
        
        // 如果有历史回放在进行中，先退出
        if (gameState.historyPlaybackMode) {
            gameState.historyPlaybackMode = false;
            gameState.historyPlaybackIndex = -1;
            setHistoryPlaybackHint(false);
        }
        
        gameState.dialogueQueue = parts.map(part => ({
            speaker: part.type === '旁白' ? '旁白' : (part.type || '旁白'),
            text: part.content || part.text || '（内容为空）'
        }));
        
        gameState.isDisplayingSequence = true;
        setDialogueInputEnabled(false);
        showNextDialoguePart();
    }
    
    /**
     * 显示队列中的下一句对话
     */
    function showNextDialoguePart() {
        console.log('[showNextDialoguePart] queue length:', gameState.dialogueQueue.length);
        
        // 如果正在打字，先跳过打字机显示完整文本
        if (gameState.isTyping) {
            skipTypewriter();
            return;
        }
        
        if (gameState.dialogueQueue.length === 0) {
            gameState.isDisplayingSequence = false;
            setDialogueInputEnabled(true);
            showNextIndicator(false);
            console.log('[showNextDialoguePart] queue empty, input re-enabled');
            return;
        }
        
        const part = gameState.dialogueQueue.shift();
        console.log('[showNextDialoguePart] showing:', part.speaker, part.text.substring(0, 20));
        
        // 确保发言角色在场上（Galgame 式换角）
        ensureCharacterOnStage(part.speaker);
        
        updateChatDisplay(part.speaker, part.text, { animate: true, typewriter: true });
    }
    
    /**
     * 确保角色在场上，若不在则换角入场
     */
    function ensureCharacterOnStage(characterName) {
        if (!characterName || characterName === '旁白' || characterName === 'You' || characterName === '系统' || characterName === 'AI') return;
        
        const slots = [
            document.getElementById('character-left'),
            document.getElementById('character-center'),
            document.getElementById('character-right')
        ];
        
        // 若已在场上，无需换角
        const existingSlot = slots.find(s => s && s.dataset.characterName === characterName);
        if (existingSlot) return;
        
        // 查找角色数据
        const char = (window.characters || []).find(c => (c.name || c._legacy?.name) === characterName);
        if (!char) {
            console.warn('[ensureCharacterOnStage] 未找到角色数据:', characterName);
            return;
        }
        
        const avatar = char.visual?.avatar || char.image || char._legacy?.image || '';
        const charId = char._id || char.id || `char_${characterName}`;
        
        // 查看剩余队列中还会出现的发言者
        const remainingSpeakers = new Set(
            gameState.dialogueQueue.map(p => p.speaker)
                .filter(s => s && s !== '旁白' && s !== 'You' && s !== '系统')
        );
        
        // 优先替换：不再出现的 > 空槽位 > 从左到右
        let replaceIndex = -1;
        for (let i = 0; i < 3; i++) {
            const occupant = slots[i]?.dataset?.characterName;
            if (!occupant) {
                replaceIndex = i;
                break;
            }
            if (!remainingSpeakers.has(occupant)) {
                replaceIndex = i;
                break;
            }
        }
        if (replaceIndex === -1) replaceIndex = 0;
        
        const slot = slots[replaceIndex];
        if (!slot) return;
        
        const img = slot.querySelector('.character-image');
        
        // 淡出 → 换图 → 淡入
        slot.style.opacity = '0';
        slot.style.filter = 'brightness(1)';
        
        requestAnimationFrame(() => {
            slot.dataset.characterId = charId;
            slot.dataset.characterName = characterName;
            slot.classList.add('show');
            if (img) {
                img.src = avatar;
                img.alt = characterName;
            }
            slot.style.opacity = '1';
            console.log(`[ensureCharacterOnStage] ${characterName} → slot ${replaceIndex}`);
        });
    }
    
    /**
     * 控制输入框的可用状态
     */
    function setDialogueInputEnabled(enabled) {
        const userInput = document.getElementById('user-input');
        const sendBtn = document.getElementById('send-btn');
        const dialogueBox = document.getElementById('dialogue-box');
        
        if (userInput) {
            userInput.disabled = !enabled;
            userInput.style.opacity = enabled ? '1' : '0.5';
        }
        if (sendBtn) {
            sendBtn.disabled = !enabled;
            sendBtn.style.opacity = enabled ? '1' : '0.5';
        }
        if (dialogueBox) {
            dialogueBox.style.cursor = enabled ? 'default' : 'pointer';
        }
    }
    
    /**
     * 高亮角色立绘
     */
    function highlightCharacter(characterName) {
        const leftChar = document.getElementById('character-left');
        const centerChar = document.getElementById('character-center');
        const rightChar = document.getElementById('character-right');
        
        [leftChar, centerChar, rightChar].forEach(char => {
            if (!char) return;
            const img = char.querySelector('img');
            const isMatch = char.dataset.characterName === characterName ||
                           (img && img.alt === characterName);
            if (isMatch) {
                char.style.opacity = '1';
                char.style.transform = 'scale(1.02)';
                char.style.filter = 'brightness(1.1)';
            } else {
                char.style.opacity = '0.6';
                char.style.transform = 'scale(1)';
                char.style.filter = 'brightness(0.8)';
            }
        });
    }

    function escapeHtml(text) {
        if (!text) return '';
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    // ==================== 对话日志 ====================
    function addToDialogueLog(speaker, text) {
        const characterState = (typeof sessionManager !== 'undefined' && sessionManager?.getCharacterState)
            ? sessionManager.getCharacterState()
            : { favor: 50, trust: 50, mood: '平静' };
        gameState.dialogueHistory.push({
            speaker,
            text,
            timestamp: new Date().toISOString(),
            characterState: { ...characterState }
        });
    }

    function showDialogueLog() {
        updateDialogueLog();
        const logPanel = document.getElementById('dialogue-log');
        if (logPanel) logPanel.style.display = 'block';
    }

    function hideDialogueLog() {
        const logPanel = document.getElementById('dialogue-log');
        if (logPanel) logPanel.style.display = 'none';
    }

    function updateDialogueLog() {
        const logContent = document.getElementById('log-content');
        if (!logContent) return;
        
        if (gameState.dialogueHistory.length === 0) {
            logContent.innerHTML = '<p style="color: #666; text-align: center;">暂无对话记录</p>';
            return;
        }
        
        logContent.innerHTML = gameState.dialogueHistory.map((entry, index) => {
            const speakerColor = window.characterColors?.[entry.speaker] || '#d4a574';
            return `
                <div class="log-entry" data-index="${index}">
                    <span class="log-entry-speaker" style="color: ${speakerColor};">${escapeHtml(entry.speaker)}:</span>
                    <span class="log-entry-text">${escapeHtml(entry.text)}</span>
                </div>
            `;
        }).join('');
        
        // 绑定点击跳转
        logContent.querySelectorAll('.log-entry').forEach(el => {
            el.addEventListener('click', () => {
                const idx = parseInt(el.dataset.index, 10);
                jumpToDialogue(idx);
            });
        });
        
        // 滚动到底部
        logContent.scrollTop = logContent.scrollHeight;
    }
    
    function jumpToDialogue(index) {
        if (index < 0 || index >= gameState.dialogueHistory.length) return;
        
        const entry = gameState.dialogueHistory[index];
        if (!entry) return;
        
        // 停止任何进行中的打字机
        stopTypewriter();
        
        // 清空当前队列，避免冲突
        gameState.dialogueQueue = [];
        gameState.isDisplayingSequence = false;
        
        // 进入历史回放模式：点击对话框可以逐条推进到后续历史记录
        gameState.historyPlaybackMode = true;
        gameState.historyPlaybackIndex = index;
        
        // 恢复显示
        updateChatDisplay(entry.speaker, entry.text, { animate: false, skipLog: true });
        
        // 恢复角色立绘
        if (entry.speaker !== '旁白' && entry.speaker !== 'You' && entry.speaker !== '系统') {
            ensureCharacterOnStage(entry.speaker);
            highlightCharacter(entry.speaker);
        } else {
            resetCharacterHighlight();
        }
        
        // 恢复角色状态（如果有快照）
        if (entry.characterState && typeof sessionManager !== 'undefined' && sessionManager?.updateCharacterState) {
            sessionManager.updateCharacterState({
                favor: entry.characterState.favor,
                trust: entry.characterState.trust,
                mood: entry.characterState.mood,
                absolute: true
            });
            // 同时触发UI更新事件
            window.dispatchEvent(new CustomEvent('characterStatsUpdated', {
                detail: { favorDelta: 0, trustDelta: 0, newMood: entry.characterState.mood, absolute: entry.characterState }
            }));
        }
        
        // 历史回放期间禁用输入，提示用户点击推进
        setDialogueInputEnabled(false);
        showNextIndicator(true);
        setHistoryPlaybackHint(true);
        
        hideDialogueLog();
        showToast(`已跳转至对话记录 #${index + 1}，点击推进后续记录`, 'info');
    }
    
    /**
     * 推进到下一条历史记录（历史回放模式）
     */
    function showNextHistoryEntry() {
        gameState.historyPlaybackIndex++;
        
        if (gameState.historyPlaybackIndex >= gameState.dialogueHistory.length) {
            // 已追上最新状态，退出回放模式
            gameState.historyPlaybackMode = false;
            gameState.historyPlaybackIndex = -1;
            setDialogueInputEnabled(true);
            showNextIndicator(false);
            setHistoryPlaybackHint(false);
            showToast('已追上最新对话，可以继续游戏', 'success');
            return;
        }
        
        const entry = gameState.dialogueHistory[gameState.historyPlaybackIndex];
        updateChatDisplay(entry.speaker, entry.text, { animate: false, skipLog: true });
        
        // 恢复角色立绘
        if (entry.speaker !== '旁白' && entry.speaker !== 'You' && entry.speaker !== '系统') {
            ensureCharacterOnStage(entry.speaker);
            highlightCharacter(entry.speaker);
        } else {
            resetCharacterHighlight();
        }
        
        // 恢复角色状态
        if (entry.characterState && typeof sessionManager !== 'undefined' && sessionManager?.updateCharacterState) {
            sessionManager.updateCharacterState({
                favor: entry.characterState.favor,
                trust: entry.characterState.trust,
                mood: entry.characterState.mood,
                absolute: true
            });
            window.dispatchEvent(new CustomEvent('characterStatsUpdated', {
                detail: { favorDelta: 0, trustDelta: 0, newMood: entry.characterState.mood, absolute: entry.characterState }
            }));
        }
        
        // 如果后面还有记录，继续显示推进提示
        if (gameState.historyPlaybackIndex < gameState.dialogueHistory.length - 1) {
            showNextIndicator(true);
        } else {
            showNextIndicator(false);
        }
    }
    
    /**
     * 显示/隐藏历史回放模式提示
     */
    function setHistoryPlaybackHint(show) {
        const hint = document.getElementById('history-playback-hint');
        const dialogueBox = document.getElementById('dialogue-box');
        
        if (hint) {
            hint.style.display = show ? 'flex' : 'none';
        }
        if (dialogueBox) {
            dialogueBox.classList.toggle('history-active', show);
        }
        
        console.log('[HistoryPlayback] hint:', show, 'mode:', gameState.historyPlaybackMode, 'index:', gameState.historyPlaybackIndex);
    }
    
    function resetCharacterHighlight() {
        const leftChar = document.getElementById('character-left');
        const centerChar = document.getElementById('character-center');
        const rightChar = document.getElementById('character-right');
        [leftChar, centerChar, rightChar].forEach(char => {
            if (!char) return;
            char.style.opacity = '1';
            char.style.transform = 'scale(1)';
            char.style.filter = 'brightness(1)';
        });
    }

    // ==================== AI日志 ====================
    function showAiLog() {
        const aiLogPanel = document.getElementById('ai-log');
        if (aiLogPanel) aiLogPanel.style.display = 'block';
    }

    function hideAiLog() {
        const aiLogPanel = document.getElementById('ai-log');
        if (aiLogPanel) aiLogPanel.style.display = 'none';
    }

    // ==================== 提示消息 ====================
    function showToast(message, type = 'info') {
        // 创建提示元素
        const toast = document.createElement('div');
        toast.style.cssText = `
            position: fixed;
            top: 20px;
            left: 50%;
            transform: translateX(-50%);
            padding: 12px 24px;
            border-radius: 8px;
            color: #fff;
            font-size: 14px;
            z-index: 10000;
            animation: fadeIn 0.3s ease;
        `;
        
        // 根据类型设置颜色
        const colors = {
            success: '#4CAF50',
            error: '#f44336',
            warning: '#ff9800',
            info: '#2196F3'
        };
        toast.style.background = colors[type] || colors.info;
        toast.textContent = message;
        
        document.body.appendChild(toast);
        
        // 3秒后自动移除
        setTimeout(() => {
            toast.style.animation = 'fadeOut 0.3s ease';
            setTimeout(() => toast.remove(), 300);
        }, 3000);
    }

    // ==================== 全局函数 ====================
    
    /**
     * 打开设置页面
     * 用于 galgame_framework.html 中的"去设置"按钮
     */
    function openSettingsPage() {
        const gameId = window.APP_CONFIG?.utils?.getCurrentGameId?.() || 'dahuang';
        if (gameId) {
            window.location.href = `settings.html?id=${gameId}`;
        } else {
            console.warn('[GameMain] 无法获取游戏ID，无法跳转到设置页面');
            alert('无法获取游戏ID，请重新加载页面');
        }
    }
    
    // 导出到全局
    window.openSettingsPage = openSettingsPage;
    window.gameState = gameState;
    window.handleChatMessage = handleChatMessage;
    window.updateChatDisplay = updateChatDisplay;
    window.playDialogueSequence = playDialogueSequence;
    window.showNextDialoguePart = showNextDialoguePart;
    window.showToast = showToast;
    window.showDialogueLog = showDialogueLog;
    window.hideDialogueLog = hideDialogueLog;
    window.showAiLog = showAiLog;
    window.hideAiLog = hideAiLog;
    window.jumpToDialogue = jumpToDialogue;
    window.skipTypewriter = skipTypewriter;

})();
