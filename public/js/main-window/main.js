/**
 * 主窗口 v9.2 入口
 * Phase 2：接入真实后端 API（登录/存档/角色）
 */

import { renderCharacters, renderDialogue, renderOpeningNarration, refreshOpeningNarration, clearStage } from './renderer.js?v=91';
import { initCamera } from './camera.js?v=91';
import { bindEvents } from './interactions.js?v=91';
import { setState, state } from './state.js?v=91';
import { parseUrlParams } from './state-bridge.js?v=91';
import { authApi, saveApi, characterApi, sceneApi, gameApi, aiConfigApi, settingsApi, dialogueApi } from './api.js?v=91';
import { setToken, getToken, setUserId, getUserId } from './auth-helpers.js?v=91';
import { updateHUD, refreshCelestialData, startHUDAutoRefresh } from './hud.js?v=91';
import { bindTimeAxisEvents } from './time-axis.js?v=91';
import { bindTimeControls } from './time-control.js?v=91';
import { refreshParticles } from './particle-background.js?v=91';
import { getStoredUISettings, applyUISettings } from './ui-settings.js?v=91';
import { init as initVoiceService } from './voice-service.js?v=91';
// ★T-10 / G3：对话表头「📜 同行路程」回看入口（只读弹层；不写对话历史）
import { initJourneyIndex } from './journey-index.js?v=91';

import { ingestVRC } from './vrc-adapter.js?v=91';
import { loadDialogueHistory, fetchAndMergeDialogueHistory } from './dialogue-service.js?v=91';
import { moveToScene, refreshStageCharacters } from './panels.js?v=91';
// ★S3：dev 调试面需直接驱动心跳处理器（见 init() 末 `window.__dhjqDebug`）；生产路径不使用本导入。
import { handleHeartbeatEvents } from './heartbeat-handler.js?v=91';
import { watchWorldSettling } from './world-settlement.js?v=91';
import { getStoredStageSettings, DEFAULT_SETTINGS as DEFAULT_STAGE_SETTINGS } from './stage-settings.js?v=91';
import { initRealmRail } from './realm-rail.js?v=91';
import { restoreActiveRealmFromServer } from './realm-layer.js?v=91';

function initDevMode() {
    const params = parseUrlParams();
    const isDev = params.dev || localStorage.getItem('main_window_dev') === '1';

    setState({ isDev });

    if (isDev) {
        document.body.classList.add('dev-mode');
    }

    // 观测台不再在玩家 UI 暴露；仅在 dev 模式下通过 Shift+O 或控制台打开
    if (isDev) {
        window.openObservatory = () => {
            const query = new URLSearchParams();
            if (state.gameId) query.set('gameId', state.gameId);
            if (state.saveId) query.set('saveId', state.saveId);
            if (state.token) query.set('token', state.token);
            const url = `dialogue-bead-observatory.html${query.toString() ? '?' + query.toString() : ''}`;
            window.open(url, '_blank', 'width=1400,height=900');
        };
    }
}

async function resolveGameId(key) {
    if (!key) return null;
    try {
        const result = await gameApi.resolveId(key);
        return result?.data || result || null;
    } catch (e) {
        console.warn('[MainWindow] 解析游戏 ID 失败:', e.message);
        return null;
    }
}

async function loadInitialSave() {
    const params = parseUrlParams();

    // URL 参数中的 token 优先级最高
    if (params.token) {
        setToken(params.token);
    }

    const token = getToken();
    if (!token) {
        console.warn('[MainWindow] 未找到登录 token，显示登录覆盖层');
        showLoginOverlay();
        return;
    }

    setState({ token });

    try {
        let saveId = params.saveId;

        // 未指定 saveId 时加载最近一个存档
        if (!saveId) {
            const listResult = await saveApi.list({ limit: 1 });
            const saves = listResult?.data?.saves || listResult?.saves || [];
            if (saves.length === 0) {
                console.warn('[MainWindow] 当前用户无存档');
                return;
            }
            saveId = saves[0]._id;
        }

        const saveResult = await saveApi.get(saveId);
        const save = saveResult?.data || saveResult;
        if (!save) {
            console.warn('[MainWindow] 加载存档失败');
            return;
        }

        let gameId = save.gameId || params.gameId;
        let gameSlug = gameId;

        if (gameId) {
            // 统一调用 resolve-id 获取 _id 与 slug（兼容自定义 ID）
            const resolved = await resolveGameId(gameId);
            if (resolved) {
                gameId = resolved._id || gameId;
                gameSlug = resolved.slug || gameSlug;
            }
        }

        const currentSceneId = save.data?.worldState?.currentLocation || save.worldState?.currentLocation || null;

        // P1: 优先从后端拉取历史，再与 localStorage 离线缓存合并
        let dialogueHistory = loadDialogueHistory(saveId);
        setState({ saveId, save, gameId, gameSlug, currentSceneId, dialogueHistory });

        try {
            // P1: 只用 saveId 拉取历史；gameId 由 save 自身决定，避免 URL gameId 与 save.gameId 不一致导致漏数据
            const merged = await fetchAndMergeDialogueHistory(saveId);
            if (merged && merged.length > 0) {
                dialogueHistory = merged;
                setState({
                    dialogueHistory,
                    dialogueHistoryMeta: {
                        loaded: 50,
                        hasMore: true,
                        isLoading: false
                    }
                });
            }
        } catch (e) {
            console.warn('[MainWindow] 后端历史加载失败，使用本地缓存:', e.message);
        }

        if (window.MapChannel) {
            window.MapChannel.init(saveId);

            // 订阅地图窗口的场景导航请求
            window.MapChannel.subscribe('navigate-request', (payload) => {
                // realm/_realmLoading 下跨窗移动也 fail-closed；HUD 禁用不是跨窗写口的替代品。
                if (state.layerMode === 'realm' || state._realmLoading) {
                    import('./realm-layer.js?v=91').then(m => m.showRealmParentToast()).catch(() => {});
                    return;
                }
                if (payload && payload.targetSceneId) {
                    console.log('[MainWindow] 收到地图窗口导航请求:', payload.targetSceneId);
                    moveToScene(payload.targetSceneId);
                }
            });

            // ★D-7C：地图窗平铺世界图 d4→d5「邀约」→ 主窗复用同一个邀请弹层。
            //   地图窗只广播，不直接建珠/写库；主窗打开 movement-dialog 后仍走原 /invite 链路。
            window.MapChannel.subscribe('invite-request', async (payload) => {
                if (state.layerMode === 'realm' || state._realmLoading) {
                    import('./realm-layer.js?v=91').then(m => m.showRealmParentToast()).catch(() => {});
                    return;
                }
                if (!payload || !payload.targetSceneId) return;
                try {
                    window.focus();
                    const mod = await import('./movement-dialog.js?v=91');
                    mod.openMovementInviteDialog({
                        targetSceneId: payload.targetSceneId,
                        targetSceneName: payload.targetSceneName || ''
                    });
                } catch (e) {
                    console.warn('[MainWindow] D7C 邀约弹层打开失败:', e.message);
                }
            });
        }

        // 加载游戏基础信息
        if (gameSlug) {
            try {
                const gameResult = await gameApi.getBySlug(gameSlug);
                setState({ game: gameResult?.data || gameResult });
            } catch (e) {
                console.warn('[MainWindow] 加载游戏信息失败:', e.message);
            }
        }

        // 加载当前场景的在场角色并渲染；若当前场景无人，舞台保持为空（不回退到游戏全部角色）
        // QMZ-20260811-001（2026-08-11）：原 fallback 将 characters 置为 allCharacters，
        // 导致场景无人时 4 人 CG 全显（舞台污染）+ currentParticipants 误判多人 → 单人场景
        // 误走导演链路（dialogue-service.js auto 判断 participantCount>=2）。全部角色数据
        // 仍写入 characterCache 供角色面板/调度使用，但不再入舞台。
        if (gameId) {
            let allCharacters = [];
            try {
                const charResult = await characterApi.list({ gameId, saveId });
                allCharacters = charResult?.data?.data || charResult?.data || [];
                // P1: 缓存完整角色数据，供场景/心跳极简列表恢复高清 CG
                if (allCharacters.length) {
                    const cache = new Map(state.characterCache);
                    for (const c of allCharacters) {
                        const id = c._id || c.id || c.characterId;
                        if (id) cache.set(id, c);
                    }
                    setState({ characterCache: cache });
                }
            } catch (e) {
                console.warn('[MainWindow] 加载全部角色失败:', e.message);
            }

            let sceneCharacters = [];
            let source = 'scene';
            if (currentSceneId) {
                try {
                    // ★2026-09-21 口径收敛：补传完整 gameTime（只传 hour 会掉进后端"裸底稿"旧路）
                    const _gt = save.data?.worldState?.gameTime || {};
                    const charResult = await sceneApi.characters(currentSceneId, {
                        gameId, saveId,
                        hour: _gt.hour, year: _gt.year, month: _gt.month, day: _gt.day
                    });

                    sceneCharacters = charResult?.data?.characters || charResult?.data || [];
                } catch (e) {
                    console.warn('[MainWindow] 加载场景角色失败:', e.message);
                }
            }

            let characters = [];
            if (sceneCharacters && sceneCharacters.length > 0) {
                const sceneMap = new Map(sceneCharacters.map(c => [c.characterId || c.id || c._id, c]));
                // 按场景角色顺序排列，保留完整角色数据（本命卦、五行等）
                characters = sceneCharacters.map(sc => {
                    const id = sc.characterId || sc.id || sc._id;
                    const full = allCharacters.find(c => (c._id || c.id || c.characterId) === id) || {};
                    return { ...full, ...sc, _id: id, currentScene: currentSceneId };
                }).filter(c => c._id);
            } else {
                source = 'fallback';
                console.warn('[MainWindow] 当前场景无角色，舞台保持为空（全部角色仅入 characterCache，不入舞台）');
            }

            // 映射为 normalizeCharacter 可识别的结构
            const mapped = characters.map(c => ({
                _id: c.characterId || c.id || c._id,
                name: c.characterName || c.name,
                // 优先使用 visual 下高清 CG，避免 settings 生成的 .th.png 缩略图
                avatar: c.visual?.avatar || c.avatar,
                emotion: c.emotion,
                currentActivity: c.activity || c.currentActivity,
                currentScene: currentSceneId,
                ...c
            }));
            // MULTI-DIALOGUE-P0: 主窗口默认场景群像模式，不锁定单一 currentCharacterId
            const currentCharacterId = null;
            const currentParticipants = mapped.map(c => c._id || c.id || c.characterId).filter(Boolean);
            setState({ characters: mapped, currentCharacterId, currentParticipants, dialogueMode: 'scene' });
            console.log('[MainWindow] 首次渲染角色（默认舞台设置）time:', performance.now());
            renderCharacters(mapped);
            if (source === 'fallback') {
                console.warn('[MainWindow] 当前场景无角色，已回退到全部角色，currentParticipants:', currentParticipants);
            } else {
                console.log('[MainWindow] 场景模式已启用，在场角色:', currentParticipants);
            }
        }

        // 加载当前场景并设置背景 CG
        if (currentSceneId && gameId) {
            try {
                const sceneResult = await sceneApi.get(currentSceneId, { gameId });
                const scene = sceneResult?.data || sceneResult || {};
                setState({ currentScene: scene });
                const bgUrl = scene.backgroundCG?.levelView || scene.backgroundCG?.thumbnail || scene.customIconUrl || '';
                if (bgUrl) {
                    const bgLayer = document.getElementById('background-layer');
                    if (bgLayer) {
                        bgLayer.style.backgroundImage = `url('${bgUrl}')`;
                        bgLayer.style.backgroundSize = 'cover';
                        bgLayer.style.backgroundPosition = 'center';
                        bgLayer.style.backgroundRepeat = 'no-repeat';
                        console.log('[MainWindow] 初始化背景 CG 已设置:', scene.name || scene.sceneName, '->', bgUrl.substring(0, 60) + '...');
                    }
                } else {
                    console.warn('[MainWindow] 当前场景无背景 CG:', currentSceneId);
                }
            } catch (e) {
                console.warn('[MainWindow] 加载场景背景失败:', e.message);
            }
        }

        await refreshCelestialData();
        startHUDAutoRefresh();

        // 加载 AI 配置与预设
        await loadAIConfig();

        // P1: 加载用户偏好（逐字速度等）
        await loadUserPreferences();

        // 加载并应用界面设置（对话栏透明度、音频占位）
        loadUISettings();

        // TD-20260914-PROLOGUE-P0 S4：序章在入场旁白之前播（旁白先响 = 错序）。
        // ★TD-20261016-OPENING-ARCH（丙案）：接线改为「**遍历 `config.opening.sequence` 找第一个未播的 instance**」
        //   （★今天只有 1 条 ⇒ 行为与旧 `shouldPlayPrologue` **逐字同**）；
        //   companionRef 缺省 ⇒ 无立绘·不抛错；任意失败降级直接进入（开场永不该挡住进世界）。
        try {
            const { resolveOpeningSequence, resolveLedgerInstance, playOpening } = await import('./prologue.js?v=91');
            const openingInstance = resolveLedgerInstance(resolveOpeningSequence(state.game), state.save);
            if (openingInstance) {
                await playOpening(openingInstance, { save: state.save, gameId: state.gameId, saveId: state.saveId });
            }
        } catch (e) {
            console.warn('[MainWindow] 序章播放失败（降级直接进入）:', e.message);
        }

        // P2.5B：先恢复 active realm，再决定是否生成普通开场旁白。
        // 旧顺序先 refreshOpeningNarration 后 restoreActiveRealmFromServer，会让继续按钮在刷新空窗误走普通 dialogue。
        setState({ _realmLoading: true });
        let restoredRealm = null;
        try {
            await initRealmRail();
            restoredRealm = await restoreActiveRealmFromServer(saveId);
        } catch (realmError) {
            console.warn('[MainWindow] 游境轨/active view 恢复失败（不影响普通对话）:', realmError?.message || realmError);
        } finally {
            setState({ _realmLoading: false });
        }
        if (!['sealed', 'exploring'].includes(restoredRealm?.persistentState)) {
            // 没有 active realm 才生成普通开场旁白；有游境时不得覆盖 sealedText/exploration。
            await refreshOpeningNarration();
        }

        // P1-5: 初始化天象粒子背景
        refreshParticles();
    } catch (error) {
        // 认证失败：显示登录覆盖层
        if (error.message && (error.message.includes('401') || error.message.includes('认证') || error.message.includes('Unauthorized') || error.message.includes('令牌'))) {
            console.error('[MainWindow] 认证失败，显示登录覆盖层:', error.message);
            showLoginOverlay();
        } else {
            console.error('[MainWindow] 初始化存档失败:', error);
        }
    }
}

async function loadUserPreferences() {
    try {
        const result = await settingsApi.get();
        const settings = result?.data || result || {};
        const prefs = settings.preferences || {};
        const features = settings.features || {};
        const stageSettings = settings.stageSettings || {};
        const rawScriptwriterMode = features.scriptwriterMode;
        const scriptwriterMode = rawScriptwriterMode === undefined ? 'auto' : rawScriptwriterMode;
        const scriptwriterModeValid = ['auto', 'on', 'off'].includes(scriptwriterMode);

        if (prefs.typewriterSpeed && ['slow', 'medium', 'fast', 'instant'].includes(prefs.typewriterSpeed)) {
            setState({ typewriterSpeed: prefs.typewriterSpeed });
            console.log('[MainWindow] 逐字速度已从偏好恢复:', prefs.typewriterSpeed);
        }

        // 2026-07-08: 加载场景交互特效设置到 state，供 VRC 适配器读取
        // 默认值：色调偏移关闭，光照与粒子开启
        const sceneEffects = {
            sceneTint: features.sceneTint === true,
            sceneLighting: features.sceneLighting !== false,
            sceneParticles: features.sceneParticles !== false
        };
        setState({
            uiSettings: {
                ...state.uiSettings,
                sceneEffects,
                // ★2026-09-21：角色自主开关（后端 `features.characterAutonomy`）——
                //   ★默认 **false**（关）；与特效不同，本项是**后端行为开关**，
                //   面板（`character-autonomy-settings.js`）打开时**会再取一次后端**并做写后回读核对，
                //   故此处仅为"启动时已知值"，**不作权威**。
                characterAutonomy: features.characterAutonomy === true,
                ...(scriptwriterModeValid ? { scriptwriterMode } : {})
            },
            scriptwriterModeStatus: scriptwriterModeValid ? 'ready' : 'invalid',
            scriptwriterModeConfirmed: scriptwriterModeValid ? scriptwriterMode : state.scriptwriterModeConfirmed,
            scriptwriterModeError: scriptwriterModeValid ? '' : '服务端返回了无法识别的导演设置，本轮临时走标准兼容链'
        });
        console.log('[MainWindow] 场景交互特效设置已加载:', sceneEffects,
            '· 角色自主:', features.characterAutonomy === true);

        // 2026-07-09: 加载舞台设置到 state，实现参数锁定
        // 三层合并：默认值 < 后端持久化 < 本地存储（即时保存最可靠）。
        // 原因：settingsApi.savePreferences 有 800ms debounce，用户快速 F5 时后端可能尚未
        // 同步最新 zoomFactor；此外后端 stageSettings 可能仍保留旧默认值或被其他调用覆盖。
        // 本地存储在滑块拖动时立即写入，因此优先级最高，可避免 F5 后放大效果丢失。
        const effectiveStageSettings = {
            ...DEFAULT_STAGE_SETTINGS,
            ...stageSettings,
            ...getStoredStageSettings()
        };
        setState({ stageSettings: effectiveStageSettings });
        console.log('[MainWindow] 舞台设置已加载:', effectiveStageSettings);
        // 关键：用加载到的舞台设置重新渲染角色 CG，否则 F5 后仍使用默认参数
        if (state.characters?.length > 0) {
            console.log('[MainWindow] 从偏好设置重新渲染角色（应用持久化舞台设置）time:', performance.now());
            // 2026-07-09: 清空半完成状态的舞台，避免 loadInitialSave 的异步 enter 动画
            // 与本次渲染并发竞争，导致持久化 stageSettings 被默认值覆盖
            clearStage();
            renderCharacters(state.characters);
        }
    } catch (error) {
        console.warn('[MainWindow] 加载用户偏好失败:', error.message);
        setState({
            scriptwriterModeStatus: 'source_unavailable',
            scriptwriterModeError: '导演设置来源暂时不可用，本轮临时走标准兼容链'
        });
        // 后端不可用：尝试从 localStorage 恢复舞台设置
        try {
            const fallbackSettings = getStoredStageSettings();
            if (Object.keys(fallbackSettings).length > 0) {
                setState({ stageSettings: fallbackSettings });
                console.log('[MainWindow] 舞台设置已从本地存储恢复:', fallbackSettings);
                if (state.characters?.length > 0) {
                    console.log('[MainWindow] 从本地存储重新渲染角色（应用持久化舞台设置）time:', performance.now());
                    // 2026-07-09: 同后端成功分支，清空舞台避免并发 updateStage 竞争
                    clearStage();
                    renderCharacters(state.characters);
                }
            }
        } catch (e) {
            console.warn('[MainWindow] 从本地存储恢复舞台设置失败:', e.message);
        }
    }
}

function loadUISettings() {
    try {
        const settings = getStoredUISettings();
        // 本地只补纯界面项；后端行为键即使在旧 JSON 里残留，也不得覆盖刚读到的服务端值。
        const {
            scriptwriterMode: _localScriptwriterMode,
            sceneEffects: _localSceneEffects,
            characterAutonomy: _localCharacterAutonomy,
            ...localOnly
        } = settings || {};
        const merged = { ...state.uiSettings, ...localOnly };
        setState({ uiSettings: merged });
        applyUISettings(merged);
        console.log('[MainWindow] 界面设置已恢复:', merged);
    } catch (error) {
        console.warn('[MainWindow] 加载界面设置失败:', error.message);
    }
}

async function loadAIConfig() {
    try {
        const result = await aiConfigApi.get();
        const config = result?.data || result;
        if (config) {
            state.aiSettings = config;
            console.log('[MainWindow] AI 配置已加载:', config.model || 'default');
        }

        const presetsResult = await aiConfigApi.getPresets();
        const presets = presetsResult?.data || [];
        state.aiPresets = presets;
        if (presets.length > 0) {
            console.log('[MainWindow] AI 预设已加载:', presets.length, '个');
        }
    } catch (error) {
        console.warn('[MainWindow] 加载 AI 配置失败:', error.message);
    }
}

// ===================== 登录覆盖层 =====================

let authEventListenerBound = false;

function initAuthEventListener() {
    if (authEventListenerBound) return;
    authEventListenerBound = true;
    
    window.addEventListener('api:auth-required', (e) => {
        console.warn('[MainWindow] API 认证失败:', e.detail?.message, '| endpoint:', e.detail?.endpoint);
        // 避免重复显示
        const overlay = document.getElementById('login-overlay');
        if (overlay && overlay.style.display === 'flex') return;
        showLoginOverlay();
    });
}

function showLoginOverlay() {
    const overlay = document.getElementById('login-overlay');
    if (overlay) {
        overlay.style.display = 'flex';
    }
    bindLoginOverlayEvents();
}

function hideLoginOverlay() {
    const overlay = document.getElementById('login-overlay');
    if (overlay) {
        overlay.style.display = 'none';
    }
    const errorEl = document.getElementById('login-overlay-error');
    if (errorEl) errorEl.textContent = '';
}

let loginEventsBound = false;

function bindLoginOverlayEvents() {
    if (loginEventsBound) return;
    loginEventsBound = true;

    const form = document.getElementById('login-overlay-form');
    if (!form) return;

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const username = document.getElementById('overlay-username')?.value.trim();
        const password = document.getElementById('overlay-password')?.value;
        const errorEl = document.getElementById('login-overlay-error');

        if (!username || !password) {
            if (errorEl) errorEl.textContent = '请输入用户名和密码';
            return;
        }

        try {
            const result = await authApi.login(username, password);
            if (result.success && result.data?.token) {
                setToken(result.data.token);
                setUserId(result.data.user?._id || result.data.user?.id);
                localStorage.setItem('galgame_user', JSON.stringify(result.data.user));
                
                if (errorEl) errorEl.textContent = '';
                hideLoginOverlay();
                
                // 重新初始化存档
                console.log('[MainWindow] 登录成功，重新加载存档...');
                try {
                    await loadInitialSave();
                } catch (reloadErr) {
                    console.error('[MainWindow] 登录后加载存档失败:', reloadErr);
                    if (errorEl) {
                        errorEl.textContent = '登录成功但加载数据失败，请刷新页面重试';
                    }
                    // 显示覆盖层让用户知道出了问题
                    showLoginOverlay();
                }
            } else {
                if (errorEl) errorEl.textContent = result.message || '登录失败';
            }
        } catch (err) {
            console.error('[MainWindow] 登录失败:', err);
            if (errorEl) errorEl.textContent = err.message || '网络错误，请重试';
        }
    });
}

// ===================== 初始化 =====================

async function init() {
    console.log('[MainWindow] v9.2 初始化');

    initDevMode();

    // [AUTH-401] 全局监听 API 认证失败事件，自动显示登录覆盖层
    initAuthEventListener();

    // 2026-07-09: 不要在 init() 开始时就渲染 mockCharacters，
    // 避免 loadInitialSave 的真实角色渲染前产生一次无意义的默认缩放舞台。
    // SCENE-OPENING-2026-0723: 入场对话改由 loadInitialSave() 完成后
    // 通过 renderOpeningNarration() 动态生成，不再在此处调用 renderDialogue()。
    // 仅初始化占位对话框骨架，内容由 loadInitialSave 填充。
    initCamera();
    bindEvents();
    bindTimeAxisEvents();
    bindTimeControls();

    // AIVOICE · 语音服务初始化（读档位 + 监听 dialogue:voice 事件）
    initVoiceService();

    // ★T-10 / G3：行程回看入口（📜）绑定——只读，每次打开拉一次 API
    initJourneyIndex();

    // ★2026-10-26（TD-20261026-VOICE-NAV · 雷定音「来信提示」）：传音角标轮询
    //   ★面板关了也跑（来信提示不该依赖"你开了传音窗"）——★同一 `POLL_MS`，不新增请求频率。
    const { startBadgePolling } = await import('./message-window.js?v=91');
    startBadgePolling();

    // Phase 2：自动加载存档与角色
    await loadInitialSave();

    // ★2026-12-20（长距 /move 黑屏·两段式）：F5 恰好发生在「世界落定」还在后台跑时，
    //   启动后补查一次 worldSettling；若在落定中则挂同一 watcher，落定后补刷一次（不遮屏）。
    try {
        if (state.saveId) {
            const wsResult = await saveApi.worldState(state.saveId);
            const wsData = wsResult?.data || wsResult || {};
            if (wsData.worldSettling === true) {
                watchWorldSettling(state.saveId, {
                    onSettled: async () => {
                        await refreshStageCharacters();
                        await refreshCelestialData();
                        updateHUD();
                    }
                });
            }
        }
    } catch (e) {
        console.warn('[MainWindow] 启动时查询世界落定态失败（不影响首屏）:', e && e.message);
    }

    // 调试：暴露状态到 window（生产环境可移除）
    window.__mainWindowState = state;
    // ★TD-20260916-COMPANION-FIX S3（dev-only 调试面）：舞台角色刷新的**唯一入口**与心跳处理器的
    //   dev 句柄。用途 = 实测/Playwright 直接驱动"心跳后刷新"这一世界事件（浏览器侧无法从
    //   app 外部触达 ES module 导出），从而对「她已不在本场景」的刷新做**真读数**与**反事实**。
    //   仅在 `?dev=1`（或 localStorage main_window_dev=1）时挂出 ⇒ 玩家侧不可见、行为零影响。
    //   ★非"测试专用后门"而是 dev 调试面，与上方 `window.__mainWindowState` 同族同门。
    //   ★反事实纪律：断言**不得**直接调 `__dhjqDebug.refreshStageCharacters` 充数——
    //     主断言必须走真实触发点（本句柄驱动 `handleHeartbeatEvents`）。
    if (state.isDev) {
        window.__dhjqDebug = {
            refreshStageCharacters,
            handleHeartbeatEvents,
            getStageCharacters: () => (Array.isArray(state.characters) ? state.characters : []).map(c => c._id || c.id || c.characterId)
        };
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
