/**
 * 新版主窗口与现有 SaveStateBridge / SessionManager 的适配层
 * 负责把后端存档数据同步到新版状态，以及把新版变更写回存档
 */

import { state } from './state.js?v=70';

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
