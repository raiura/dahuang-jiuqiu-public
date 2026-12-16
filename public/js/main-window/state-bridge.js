/**
 * 新版主窗口与现有 SaveStateBridge / SessionManager 的适配层
 * 负责把后端存档数据同步到新版状态，以及把新版变更写回存档
 */

import { state } from './state.js?v=69';

/**
 * 从现有全局 SaveStateBridge / SessionManager 中恢复状态
 * 若全局不存在，则按传入的 saveData 初始化
 */
export function restoreFromLegacy(saveData, saveId) {
    const bridge = window.saveStateBridge;
    const session = window.sessionManager;

    if (bridge && typeof bridge.loadFromSave === 'function') {
        bridge.loadFromSave(saveData, saveId);
    }

    if (session && typeof session.init === 'function') {
        const gameId = saveData?.gameId || saveData?.game?._id;
        session.init({
            gameId,
            saveId,
            characterId: state.currentCharacterId,
            userId: state.userId
        });
    }
}

/**
 * 把当前新版状态保存回后端存档
 */
export async function dumpToLegacy(saveId) {
    const bridge = window.saveStateBridge;
    if (bridge && typeof bridge.dumpToSave === 'function') {
        return bridge.dumpToSave({
            gameId: state.gameId,
            saveId,
            characterId: state.currentCharacterId
        });
    }
    return null;
}

/**
 * 解析 URL 参数中的 gameId / saveId / token
 */
export function parseUrlParams() {
    const params = new URLSearchParams(window.location.search);
    return {
        gameId: params.get('gameId') || params.get('game_id'),
        saveId: params.get('saveId') || params.get('save_id'),
        token: params.get('token'),
        dev: params.get('dev') === '1'
    };
}
