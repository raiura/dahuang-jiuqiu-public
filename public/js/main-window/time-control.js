/**
 * 主窗口时间推进控制
 * TD-20260703-01 补充：在展开的时间轴面板提供 +1辰 / +2辰 / +6辰 入口
 *
 * ★★DLGLOCK L-4（`TD-20261214-DLGLOCK` §一 · 乙案锁）：对话展开中**锁住推时**——
 *   入口闸读 `state.js isDialogueOpen()`（唯一判据）+ 统一提示（dialogue-service 唯一文案）；
 *   HUD 侧（`hud.js applyDialogueOpenLock`）真禁用 `#time-axis-expanded [data-advance]` 三按钮。
 */

import { state, setState, isDialogueOpen } from './state.js?v=84';
import { saveApi } from './api.js?v=84';
import { updateHUD, refreshCelestialData } from './hud.js?v=84';
import { loadScenePanel } from './panels.js?v=84';
import { watchWorldSettling } from './world-settlement.js?v=84';
import { handleHeartbeatEvents } from './heartbeat-handler.js?v=84';
import { showDialogueMoveTimeLockToast } from './dialogue-service.js?v=84';

function getAdvanceButtons() {
    return document.querySelectorAll('#time-axis-expanded [data-advance]');
}

function setButtonsDisabled(disabled, activeBtn) {
    getAdvanceButtons().forEach(btn => {
        // ★DLGLOCK：对话展开中恒禁用（收尾时不得把锁解掉；判据唯一 = isDialogueOpen()）
        btn.disabled = !!disabled || isDialogueOpen();
    });
    if (!activeBtn) return;
    if (disabled) {
        activeBtn.dataset.originalText = activeBtn.textContent;
        activeBtn.textContent = '…';
    } else {
        activeBtn.textContent = activeBtn.dataset.originalText || activeBtn.textContent;
        delete activeBtn.dataset.originalText;
    }
}

/**
 * 推进游戏时间，并刷新 HUD、场景面板与心跳事件
 * @param {number} hours 要推进的时辰数
 */
export async function advanceTime(hours) {
    if (!state.saveId) {
        console.warn('[TimeControl] 无当前存档，无法推进时间');
        return;
    }

    // realm 不推进公共时辰；即使绕过 CSS/HUD 直调，也在任何写请求前截断。
    if (state.layerMode === 'realm' || state._realmLoading) {
        import('./realm-layer.js?v=84').then(m => m.showRealmParentToast()).catch(() => {});
        return;
    }

    // ★★DLGLOCK L-4（乙案锁·推时入口）：对话展开中 ⇒ **不请求 /time**，只给统一提示。
    //   位次：任何网络请求 / 按钮禁用副作用之前（原动作零执行）。
    //   注：推时不做「结束并推时」引导（INV §5.3：推时无引导必要；丙案引导只给移动入口）。
    if (isDialogueOpen()) {
        showDialogueMoveTimeLockToast();
        return;
    }

    const activeBtn = document.querySelector(`#time-axis-expanded [data-advance="${hours}"]`);
    setButtonsDisabled(true, activeBtn);
    setState({ _timeAdvancing: true });

    try {
        const result = await saveApi.advanceTime(state.saveId, hours);
        const data = result?.data || result || {};
        const newGameTime = data.newGameTime;

        if (newGameTime) {
            const save = state.save || {};
            const saveData = save.data || {};
            const worldState = saveData.worldState || {};
            setState({
                save: {
                    ...save,
                    data: {
                        ...saveData,
                        worldState: {
                            ...worldState,
                            gameTime: newGameTime
                        }
                    }
                }
            });
        }

        updateHUD();
        await refreshCelestialData();
        await loadScenePanel();
        await handleHeartbeatEvents(data.heartbeatEvents || []);

        if (window.MapChannel) {
            window.MapChannel.broadcast('time-advanced', {
                newGameTime: newGameTime,
                heartbeatEvents: data.heartbeatEvents || []
            });
        }

        // ★2026-12-20（/time 同型两段式）：回包不再等 EvolutionEngine/凝练；若仍在落定，
        //   用同一个 watcher 显示不遮屏进度徽标，落定后补一次场景/天象刷新。
        if (data.worldSettling === true) {
            watchWorldSettling(state.saveId, {
                onSettled: async () => {
                    updateHUD();
                    await refreshCelestialData();
                    await loadScenePanel();
                }
            });
        }
    } catch (error) {
        console.error('[TimeControl] 推进时间失败:', error);
        alert('推进时间失败：' + (error.message || '未知错误'));
    } finally {
        setState({ _timeAdvancing: false });
        setButtonsDisabled(false, activeBtn);
    }
}

/**
 * 绑定时间轴展开面板中的推进按钮
 */
export function bindTimeControls() {
    const container = document.getElementById('time-axis-expanded');
    if (!container) return;

    container.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-advance]');
        if (!btn) return;
        e.stopPropagation();
        const hours = parseInt(btn.dataset.advance, 10);
        if (hours > 0) {
            advanceTime(hours);
        }
    });
}
