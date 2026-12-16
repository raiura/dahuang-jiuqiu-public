/**
 * ★★存档时间取值（**唯一权威**）—— `getWorldState` / `getGameTime`
 *
 * ── 为什么要有这个模块（★2026-10-10 · `TD-20261010-VOICE-TOKEN-UI`）───────────────
 *   ★施工"交换传音号"入口时，需要把 `hour/year/month/day` 传给
 *     `sceneApi.characters`（★后端 `routes/scenes.js:679` **hour 优先取 params**，
 *      缺 params 时只剩 `hourIndex = NaN` ⇒ **在场判定会被削弱**；
 *      ★年/月/日可由后端从存档回填 `:673/:688`，**但 hour 不行**）。
 *   ★而我去找这个取值时发现：★同一行代码**已经在三处各写了一遍**：
 *     · `hud.js:46-53`（`getWorldState` + `getGameTime`）
 *     · `panels.js:166-169`（`getGameTime`，内联取值）
 *     · `time-axis.js:13-16`（`getGameTime`，内联取值）
 *     ——★三处**逐字相同**（`worldState.gameTime || worldState.time || {}`）。
 *   ★按本仓纪律「**不重复实现**」与 `会典 85` 形态①（同一语义不得两处实现）
 *     ⇒ ★**提为公共模块**，四处共用一份（★本模块 = 唯一权威）。
 *
 * ★语义（三处原文逐字保留，**不改一个字节**）：
 *   存档可能在 `state.save.data.worldState`（后端 `save.data`）或 `state.save.worldState`
 *   （旧形态）⇒ 两处都试；时间键可能是 `gameTime`（现役）或 `time`（旧）⇒ 亦然。
 *
 * ★★本模块**只读**：不写 `state`、不折算历法（历法权威在 `config/time-hierarchy` 一处）。
 */

import { state } from './state.js?v=69';

/** 存档里的 `worldState`（取不到 ⇒ `{}`，★不抛） */
export function getWorldState() {
    return state.save?.data?.worldState || state.save?.worldState || {};
}

/** 游戏时间对象（`{year, month, day, hour, …}`；取不到 ⇒ `{}`，★不抛） */
export function getGameTime() {
    const worldState = getWorldState();
    return worldState.gameTime || worldState.time || {};
}
