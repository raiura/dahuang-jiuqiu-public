/**
 * 面板内容管理
 * Phase 4：场景 / 角色 / 经历 / 设置 面板内容填充
 */

import { state, setState, isDialogueOpen } from './state.js?v=91';
// ★★DLGLOCK L-5（TD-20261214-DLGLOCK §一 · 丙案）：对话展开中移动入口改为「结束并前往」。
//   `endDialogueAndGo` = 预检 → 确认 → 手动收束轮封珠 → 原移动 的**唯一**编排口；
//   `showDialogueMoveTimeLockToast` = L-4 统一提示（唯一文案，见 dialogue-service.js）。
//   注：panels 静态 import dialogue-service 无环——dialogue-service 只在函数内**动态** import 本文件。
import {
    endDialogueAndGo,
    showDialogueMoveTimeLockToast
} from './dialogue-service.js?v=91';
// ★2026-10-10（`TD-20261010-VOICE-TOKEN-UI`）：`getGameTime` 提为公共模块（★不重复实现）
import { getGameTime } from './game-time.js?v=91';
import {
    apiRequest,
    characterApi,
    sceneApi,
    worldApi,
    chronicleApi,
    settingsApi,
    saveApi
} from './api.js?v=91';
import { TYPEWRITER_SPEEDS } from './config.js?v=91';
import { renderCharacters, triggerYaoChangeBlink, refreshOpeningNarration } from './renderer.js?v=91';
import { loadStageSettingsPanel } from './stage-settings.js?v=91';
// ★2026-12-23 轻量版：最近一次主回答 token 用量（只读本地展示缓存，不参与业务判据）
import { readLastAiUsage } from './ai-usage-store.js?v=91';
// ★G3（TD-20261025-AICFG-G3）：弹层预设切换需 toast（复用既有 showToast，不另造提示件）
import { renderMainMenu, resetMenuView, showToast } from './menu-panel.js?v=91';
import { playSceneTransition } from './scene-transition.js?v=91';
import { watchWorldSettling } from './world-settlement.js?v=91';
import { updateHUD, refreshCelestialData } from './hud.js?v=91';
import { handleHeartbeatEvents } from './heartbeat-handler.js?v=91';
// MASTER-20260915-CHARCHRONICLE 批一：角色志（深读层）模块——
// 长文渲染函数已迁入 character-chronicle/render.js；本面板只留"当下快照"所需的两个摘要函数。
// 依赖方向单向：panels.js → character-chronicle/*（模块内禁反向 import 本文件）。
import { renderYaoLines, renderHoutianSummary } from './character-chronicle/render.js?v=91';
import { openCharacterChronicle } from './character-chronicle/index.js?v=91';
// 批1（TD-20261219-FRONTEND-SB1）：共用名录容器 · 势力适配器（依赖方向单向：panels.js → directory/faction-adapter.js）
import { createFactionDirectory } from './directory/faction-adapter.js?v=91';
// 批3（TD-20261230-FRONTEND-SB3）：共用名录容器 · 角色适配器（依赖方向单向：panels.js → directory/character-adapter.js）
import { createCharacterDirectory, mergeCharacterRoster } from './directory/character-adapter.js?v=91';
import { renderPublicSixViews, mountTerminalRealmLive } from './terminal-realm-live.js?v=91';

// ===== 工具函数 =====

/**
 * ★⑤乙「端详」（2026-11-14 雷批：玩法面产米走乙方案·认出者取玩家当前角色）。
 *
 * 做什么：近身应物每件旁的「端详」按钮 ⇒ 调既有 `POST /api/objects/:id/recognize`（幂等·不新造写口）。
 * 为什么用委托：面板每次渲染都会重写 innerHTML，逐按钮绑事件会随重渲染失效；document 级一次委托即可。
 * 侦察链（后端恒打含 0）：`应物-端详`（入口/结局）→ `体质-认出`（落珠）→ `应物-闻名 … 亲历=是`（读侧消费）。
 */
/** ★测试工具开关（出厂默认关）：`localStorage.galgame_test_tools = '1'` 才出现「测试·端详」 */
function examineTestToolEnabled() {
    try { return localStorage.getItem('galgame_test_tools') === '1'; } catch (_) { return false; }
}

document.addEventListener('click', async (ev) => {
    // ★2026-11-14（雷定）「端详」**不作玩家功能**：面板点击 ≠ 世界内事件，
    //   写成世界珠会让凝练编出并未发生的场景（"荒逆立在断碑前…"）。玩家侧的"知道"只应来自
    //   世界内通道（传音/对话/传闻）。此实现降级为**测试工具**：
    //   `localStorage.galgame_test_tools = '1'` 时才渲染「测试·端详」，出厂面永不出现。
    const btn = ev.target && typeof ev.target.closest === 'function'
        ? ev.target.closest('.constitution-examine-btn') : null;
    if (!btn) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (!examineTestToolEnabled()) {
        showToast('测试工具未开启：localStorage.galgame_test_tools=1', 'error');
        return;
    }
    const objectId = btn.dataset.objectId || '';
    const objectName = btn.dataset.objectName || objectId;
    const { saveId, gameId } = state;
    const playerId = String(state.playerCharacterId || '');
    if (!saveId || !gameId || !playerId) {
        showToast('端详未成：缺存档 / 游戏 / 玩家角色（档内没有你的角色？）', 'error');
        return;
    }
    if (btn.disabled) return;
    btn.disabled = true;
    const prevText = btn.textContent;
    btn.textContent = '端详中…';
    try {
        const r = await apiRequest(`/objects/${encodeURIComponent(objectId)}/recognize`, {
            method: 'POST',
            body: JSON.stringify({ gameId, saveId, recognizerId: playerId, testTool: true })
        });
        const d = (r && r.data) || r || {};
        if (d.created) showToast(`你认出了「${objectName}」·已记一笔`, 'success');
        else if (d.existing) showToast(`你早已识得「${objectName}」（不重复记）`, 'info');
        else showToast(`端详「${objectName}」未成：${d.reason || '未知原因'}`, 'error');
    } catch (e) {
        showToast(`端详失败：${e.message}`, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = prevText || '端详';
    }
});

const WEATHER_EMOJI = {
    rain: '🌧️', rainy: '🌧️', raining: '🌧️',
    snow: '❄️', snowy: '❄️',
    cloud: '☁️', cloudy: '☁️',
    sun: '☀️', sunny: '☀️', clear: '☀️',
    wind: '🍃', windy: '🍃',
    fog: '🌫️', foggy: '🌫️',
    thunder: '⛈️', storm: '⛈️'
};

function getWeatherEmoji(weather) {
    if (!weather) return '🌤️';
    return WEATHER_EMOJI[weather.toLowerCase()] || '🌤️';
}

function inferWeatherFromMoment(moment = {}) {
    if (moment.weather) return moment.weather;
    if (moment.celestial?.composite?.weather) return moment.celestial.composite.weather;
    const mental = moment.sixViews?.mental || '';
    const hexName = moment.hexagram?.name || '';
    const weatherMap = {
        '雨': 'rain', '雪': 'snow', '晴': 'clear', '阴': 'cloudy',
        '风': 'wind', '雾': 'fog', '雷': 'storm',
        '蹇': 'snow', '坎': 'rain', '兑': 'rain', '离': 'clear',
        '乾': 'clear', '坤': 'cloudy', '震': 'storm', '巽': 'wind', '艮': 'cloudy'
    };
    const match = mental.match(/天象[:：](.)/);
    if (match && weatherMap[match[1]]) return weatherMap[match[1]];
    for (const key of Object.keys(weatherMap)) {
        if (hexName.includes(key)) return weatherMap[key];
    }
    return 'clear';
}

const ELEMENT_COLORS = {
    metal: '#c0c0b0', wood: '#6aaa5a', water: '#5a8aca', fire: '#c05a3a', earth: '#baaa5a'
};

const ELEMENT_LABELS = { metal: '金', wood: '木', water: '水', fire: '火', earth: '土' };

// ===== 卦象/爻线/经历珠渲染：已迁入 character-chronicle/render.js（MASTER-20260915-CHARCHRONICLE 批一）=====
// 迁出清单（本文件不再定义，改用 import）：
//   hexagramToYao / renderYaoLines / renderHoutianSummary / renderManifestations /
//   renderAcquiredHexagramSection / renderYaoBeadItem
// 说明：显影爻辞全文与经历珠列表属"深读层"，已移入角色志弹窗（概要链入口），
//       面板只保留 renderYaoLines（本命卦象六爻 + 当前变卦一行）与 renderHoutianSummary（形相一行摘要）。

function renderFiveElements(fiveElements = {}) {
    const hasAnyValue = ['metal', 'wood', 'water', 'fire', 'earth'].some(key => Number(fiveElements[key]) > 0);
    if (!hasAnyValue) {
        return '<div class="element-empty" data-empty="true">暂无五行数据</div>';
    }
    const keys = ['metal', 'wood', 'water', 'fire', 'earth'];
    return keys.map(key => {
        const value = Math.max(0, Math.min(1, fiveElements[key] || 0));
        return `
            <div class="element-row">
                <span class="element-label" style="color:${ELEMENT_COLORS[key]}">${ELEMENT_LABELS[key]}</span>
                <div class="element-bar-bg">
                    <div class="element-bar-fill ${key}" style="width:${Math.round(value * 100)}%"></div>
                </div>
            </div>
        `;
    }).join('');
}

function mapYuanxiangToRelation(yuanxiang) {
    if (yuanxiang >= 0.7) return '知己';
    if (yuanxiang >= 0.3) return '相识';
    return '陌路';
}

function renderResonanceDots(yuanxiang = 0, activeOverride = null) {
    // ★2026-09-24：activeOverride 优先（真实相识判定的点数·与 relationTag 同源）；
    //   null ⇒ 旧映射（yuanxiang 假活态回落——后端无 acquaintance 键时的兼容路径）
    const active = activeOverride !== null
        ? activeOverride
        : (yuanxiang >= 0.7 ? 3 : (yuanxiang >= 0.3 ? 2 : (yuanxiang > 0 ? 1 : 0)));
    return [1, 2, 3].map(i =>
        `<div class="resonance-dot ${i <= active ? 'active' : ''}"></div>`
    ).join('');
}

function getCharacterAvatarUrl(name = '', avatar = '') {
    if (avatar && !avatar.startsWith('data:')) return avatar;
    if (!name || name === '无名') return '';
    return `/public/assets/characters/placeholder-${name}.png`;
}

function getCharacterAvatarGradient(name = '') {
    // 基于名字生成稳定的渐变色占位
    const colors = [
        ['#5a7a9a', '#3a4a6a'],
        ['#6a3a3a', '#3a1a2a'],
        ['#7a5a9a', '#4a3a6a'],
        ['#6a9a7a', '#3a5a4a'],
        ['#a04040', '#602040'],
        ['#8a6d3b', '#4a3a1a']
    ];
    const index = name.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0) % colors.length;
    return `linear-gradient(135deg, ${colors[index][0]}, ${colors[index][1]})`;
}

function isImageUrl(value) {
    const url = String(value || '').trim();
    if (!url || /^linear-gradient\(/i.test(url)) return false;
    return /^https?:\/\//i.test(url)
        || /^data:image\//i.test(url)
        || /^blob:/i.test(url)
        || url.startsWith('/')
        || url.startsWith('./')
        || url.startsWith('../')
        || /^assets\//i.test(url);
}

const EMOTION_KEY_MAP = {
    '平静': 'calm', '冷静': 'calm', '淡定': 'calm', '安宁': 'calm',
    '开心': 'happy', '高兴': 'happy', '快乐': 'happy', '愉悦': 'happy',
    '生气': 'angry', '愤怒': 'angry', '震怒': 'angry', '恼怒': 'angry',
    '悲伤': 'sad', '难过': 'sad', '哀伤': 'sad', '忧郁': 'sad',
    '害羞': 'shy', '羞涩': 'shy', '腼腆': 'shy',
    '惊讶': 'surprise', '吃惊': 'surprise', '意外': 'surprise',
    '严肃': 'serious', '凝重': 'serious', '凛然': 'serious',
    '受伤': 'hurt', '痛苦': 'hurt', '痛楚': 'hurt'
};

function getEmotionKey(emotion = '') {
    const key = String(emotion).trim();
    if (EMOTION_KEY_MAP[key]) return EMOTION_KEY_MAP[key];
    // 部分匹配
    for (const [cn, en] of Object.entries(EMOTION_KEY_MAP)) {
        if (key.includes(cn)) return en;
    }
    return 'calm';
}

function resolveCharacterVisuals(detail = {}) {
    const visual = detail.visual || {};
    const emotionCGs = visual.emotionCGs || {};
    return {
        emotionCGs,
        avatar: visual.avatar || detail.avatar || detail.portrait || ''
    };
}

function getCharacterPortraitUrl(detail = {}, emotion = '平静') {
    const { emotionCGs, avatar } = resolveCharacterVisuals(detail);
    const emotionKey = getEmotionKey(emotion);
    return emotionCGs[emotionKey] || emotionCGs['calm'] || avatar || '';
}

// ★2026-10-10（`TD-20261010-VOICE-TOKEN-UI`）：`getGameTime` 已提为公共模块 `game-time.js`
//   （★本处原实现与 `hud.js` / `time-axis.js` 逐字相同 ⇒ 收敛到一处·本仓「不重复实现」纪律）

const CN_NUMBERS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];

function toChineseNumber(n) {
    const num = parseInt(n, 10);
    return CN_NUMBERS[num] || String(n);
}

function formatLunarDate(time) {
    const month = time.month ?? '?';
    const day = time.day ?? '?';
    const dayMap = { 1: '初一', 2: '初二', 3: '初三', 4: '初四', 5: '初五', 6: '初六', 7: '初七', 8: '初八', 9: '初九', 10: '初十' };
    return `${toChineseNumber(month)}月${dayMap[day] || day}`;
}

function formatShichen(time) {
    const hour = time.hour ?? 0;
    // 优先使用后端已算好的 celestial.hour.branch，前端不再换算时辰
    const rawCelestial = state.currentCelestialData || state.save?.data?.worldState?.celestial || {};
    const celestialData = rawCelestial.celestial || rawCelestial;
    const branchFromBackend = celestialData.hour?.branch;
    const names = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
    const h = parseInt(hour, 10) || 0;
    const shi = branchFromBackend || names[h % 12] || '辰';
    const keIndex = Math.floor((h % 2) * 2) % 4;
    const keNames = ['初刻', '一刻', '二刻', '三刻'];
    return `${shi}·${keNames[keIndex] || '初刻'}`;
}

function escapeHtml(text) {
    if (text == null) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// ===== 菜单面板：分层游戏菜单 =====

export function loadMenuPanel() {
    const panel = document.getElementById('panel-menu');
    if (!panel) return;
    resetMenuView();
    renderMainMenu();
}

// ===== 场景面板（世界屏） =====

/**
 * ★V-22d（`TD-20261214-V22D-INVITEGATE`）：「邀约同行」弹窗的**唯一打开口**。
 *
 * 唯一来路：**无对话**时的相邻场景点击（对话展开中本入口只给锁提示，不打开该弹窗——见 click 回调）。
 * ★动态 import 避免与 movement-dialog.js 成环（其「独自前往」分支需回调用本模块的 `moveToScene`）。
 * ★弹层模块加载失败 ⇒ 退回既有行为（直接移动，不把玩家卡死在原地）。
 * @param {string} targetSceneId
 * @param {string} targetSceneName
 * @returns {Promise<void>}
 */
function openMovementInviteDialogFor(targetSceneId, targetSceneName) {
    return import('./movement-dialog.js?v=91')
        .then(m => m.openMovementInviteDialog({
            targetSceneId,
            targetSceneName: targetSceneName || '',
            // ★优先进交互通道（展开态层）；凝缩/失败由邀请链自己回落 /invite
            preferInteractive: true
        }))
        .catch(e => {
            // 弹层模块加载失败 ⇒ 退回既有行为（不把玩家卡死在原地）
            console.error('[Panels] 同行对话框加载失败，退回直接移动:', e);
            moveToScene(targetSceneId);
        });
}

export async function loadScenePanel() {
    const container = document.querySelector('#panel-scene .panel-body');
    if (!container) return;

    container.innerHTML = '<div class="panel-loading">加载场景中…</div>';

    try {
        const save = state.save;
        const worldState = save?.data?.worldState || save?.worldState || {};
        const sceneId = state.currentSceneId || worldState.currentLocation;
        const gameId = state.gameId;
        const saveId = state.saveId;

        if (!sceneId || !gameId) {
            container.innerHTML = '<div class="panel-empty">暂无场景数据</div>';
            return;
        }

        // 并行获取场景详情与在场角色
        // ★2026-09-21：在场查询补传完整 gameTime（年月日+辰）—— 只传 hour 会让后端退化成
        //   "裸底稿"那条旧路（见 `api.js sceneApi.characters` 注释与 `routes/scenes.js` 头注）。
        const _gt = getGameTime();
        const [sceneResult, charactersResult, momentResult, adjacentResult] = await Promise.all([
            sceneApi.get(sceneId, { gameId }).catch(() => null),
            sceneApi.characters(sceneId, {
                gameId, saveId,
                hour: _gt.hour, year: _gt.year, month: _gt.month, day: _gt.day
            }).catch(() => null),
            worldApi.moment(sceneId, { gameId, saveId }).catch(() => null),
            // ★P2-β-1：相邻清单只读投影；失败/旧后端 ⇒ 回落旧边（不阻塞面板）
            sceneApi.adjacentPlaces(sceneId, { gameId, limit: 12 }).catch(() => null)
        ]);

        const scene = sceneResult?.data || sceneResult || {};
        const presentChars = charactersResult?.data?.characters || charactersResult?.data || [];
        const moment = momentResult?.data || {};
        const celestial = moment.celestial || {};
        const composite = celestial.composite || {};
        // P2-3: worldState.weather 已由 timeEngine 与 celestial 同步，fallback 仅作防御
        const weather = inferWeatherFromMoment(moment) || worldState.weather || 'clear';
        const dominantHexagram = composite.hexagram || worldState.currentHexagram || '雷天大壮';
        const spiritualEnergy = composite.spiritualEnergy ?? composite.energy ?? 0.7;

        setState({ currentScene: scene, currentCelestialData: moment });

        // TD-SCHED-REFRESH（2026-09-02 雷缉「改日程主窗口仍显示旧位置」）：场景面板重载时同步刷新舞台角色。
        // 根因：主窗口首屏只在 scene 进入时拉一次 sceneApi.characters；之后仅靠 heartbeat characterMoved
        // 事件才重拉。改的是「日程表」不会推心跳 → state.characters 停在旧快照。此处面板本就每次重拉
        // presentChars（advanceTime/进场景都会调 loadScenePanel），把同一份 fresh 数据同步进舞台即可。
        const stageMapped = (presentChars || []).map(c => ({
            _id: c.characterId || c.id || c._id,
            name: c.characterName || c.name,
            avatar: c.visual?.avatar || c.avatar,
            emotion: c.emotion,
            currentActivity: c.activity || c.currentActivity,
            currentScene: sceneId,
            ...c
        }));
        setState({
            characters: stageMapped,
            currentParticipants: stageMapped.map(c => c._id || c.id || c.characterId).filter(Boolean)
        });
        renderCharacters(stageMapped);

        // 设置主窗口背景 CG（L3+ 场景图片）
        const bgUrl = scene.backgroundCG?.levelView || scene.backgroundCG?.thumbnail || scene.customIconUrl || '';
        if (bgUrl) {
            const bgLayer = document.getElementById('background-layer');
            if (bgLayer) {
                bgLayer.style.backgroundImage = `url('${bgUrl}')`;
                bgLayer.style.backgroundSize = 'cover';
                bgLayer.style.backgroundPosition = 'center';
                bgLayer.style.backgroundRepeat = 'no-repeat';
                console.log('[Panels] 背景 CG 已设置:', scene.name, '->', bgUrl.substring(0, 60) + '...');
            }
        } else {
            console.warn('[Panels] 场景无背景 CG:', scene.name, 'sceneId:', sceneId);
        }

        const time = getGameTime();

        const sceneDescription = scene.description || scene.hourlyAtmosphere?.default || (scene.sixViews?.visual ? `${scene.sixViews.visual}` : '') || '一片未被描述的土地';
        // ★P2-β-1：优先用后端相邻投影（cost 0/1）；只有投影请求失败时才回落旧 adjacentScenes 边。
        //   投影空列表是合法结果（不回落旧边），防旧边把 12/360 又带回来。
        const adjacentProjection = adjacentResult?.data || adjacentResult || null;
        let adjacentScenes;
        let adjacentTruncated = false;
        if (adjacentProjection && Array.isArray(adjacentProjection.items)) {
            adjacentScenes = adjacentProjection.items.map(s => ({
                sceneId: s.sceneId,
                sceneName: s.sceneName,
                domainTimeCost: s.cost,
                relation: s.relation
            }));
            adjacentTruncated = !!adjacentProjection.truncated;
        } else {
            adjacentScenes = (scene.connectedScenes || scene.adjacentScenes || [])
                .filter(s => (s.sceneId || s.id) !== sceneId);
        }

        const connectedHtml = adjacentScenes.map(s => {
            // ★D-4 P0.1：优先域型耗时（后端 withDomainCost 注解）；无则回落旧边权
            const cost = (s.domainTimeCost !== undefined && s.domainTimeCost !== null)
                ? s.domainTimeCost
                : (s.timeCost || 1);
            const costLabel = cost === 0 ? '几步' : (cost <= 1 ? '约1辰' : `约${cost}辰`);
            return `
            <button class="adj-scene-btn" data-scene-id="${escapeHtml(s.sceneId || s.id)}">
                ${escapeHtml(s.sceneName || s.name || s.sceneId || s.id || '未知场景')}
                <span class="adj-scene-cost">${costLabel}</span>
                <span class="arrow">→</span>
            </button>
            `;
        }).join('') || '<div class="panel-empty">暂无相邻场景</div>';

        const presentHtml = presentChars.length === 0
            ? '<div class="panel-empty">当前场景无人</div>'
            : presentChars.map(c => {
                const name = c.characterName || c.name || '无名';
                const activity = c.activity || c.currentActivity || '在此地逗留';
                const portraitUrl = getCharacterPortraitUrl(c, c.emotion || '平静') || getCharacterAvatarGradient(name);
                const isImage = isImageUrl(portraitUrl);
                const avatarStyle = isImage
                    ? `background-image:url('${portraitUrl}');background-size:350% auto;background-position:center 12%`
                    : `background:${portraitUrl}`;
                return `
                    <div class="present-char">
                        <div class="present-char-avatar" style="${avatarStyle}">${name.charAt(0)}</div>
                        <div class="present-char-info">
                            <div class="char-name">${escapeHtml(name)}</div>
                            <div>${escapeHtml(activity)}</div>
                        </div>
                    </div>
                `;
            }).join('');

        container.innerHTML = `
            <div class="scene-header-block">
                <div class="scene-name">${escapeHtml(scene.name || scene.sceneName || '未知场景')}</div>
                <div class="scene-desc">${escapeHtml(sceneDescription)}</div>
            </div>
            <details class="scene-six-views-block scene-six-views-fold" id="scene-six-views-fold" aria-label="六观完整读面">
                <summary><span class="section-label">六观</span><span class="scene-six-views-readface">完整读面</span></summary>
                <div id="scene-six-views" class="scene-six-views" data-six-view-prompt="${scene.sixViewPrompt === 'on' ? 'on' : 'off'}">
                    ${renderPublicSixViews(scene)}
                </div>
            </details>
            <div id="terminal-realm-live" class="terminal-realm-live" hidden></div>
            <div class="celestial-overview">
                <div class="celestial-weather">${getWeatherEmoji(weather)}</div>
                <div class="celestial-info">
                    <div class="hex-name">${escapeHtml(dominantHexagram)}</div>
                    <div>灵气浓度：${spiritualEnergy > 0.6 ? '充盈' : (spiritualEnergy > 0.3 ? '平稳' : '稀薄')}</div>
                    <div class="spirit-bar"><div class="spirit-bar-fill" style="width:${Math.round(spiritualEnergy * 100)}%"></div></div>
                </div>
            </div>
            <div class="time-indicator">
                <span>🕐 ${formatShichen(time)}</span>
                <span>📅 ${formatLunarDate(time)}</span>
                <span>🌍 皇极历</span>
            </div>
            <div class="section-label">在场角色</div>
            <div class="present-characters">${presentHtml}</div>
            <div class="section-label">相邻场景</div>
            <div class="adjacent-scenes">${connectedHtml}</div>
            ${adjacentTruncated ? '<div style="font-size:11px;color:var(--text-secondary);margin-top:4px;">仅显示最近 12 处</div>' : ''}
        `;

        // live 只读后端内存状态；初次渲染没有可点击入口，真实 passage 回包后才显示。
        // 不传 presentChars / 自由文本 / NPC 文本，NPC 在场不会改变读面或许可。
        void mountTerminalRealmLive(container.querySelector('#terminal-realm-live'), {
            saveId,
            parentSceneId: sceneId
        });
        // 左轨与场景面板共用当前公开 Scene；available 只在上下文变化或 view 事件时重取。
        void import('./realm-rail.js?v=91')
            .then(m => m.refreshRealmRail({ force: false }))
            .catch(error => console.warn('[Panels] 游境轨刷新失败:', error?.message || error));

        // TD-20260915-MOVEMENT-UI S1（B1 前端接线）：相邻场景 = 同行分岔点
        // 点击**不再直接移动**，而是弹出对话框（邀请同行 / 独自前往 / 自定义输入）；
        // 「独自前往」才走既有 moveToScene（一字不改其行为）。
        // 动态 import 避免与 movement-dialog.js 成环（其「独自前往」分支需回调用本模块的 moveToScene）。
        //
        // ★★TD-20261019-MOVEFLOW-NARRATIVE 乙-3（雷 2026-10-19 定音 §20.2）：**优先进交互通道**
        //   做了什么：入口多传一个 `preferInteractive: true` ⇒ 玩家选中同行者后，邀请链会先打
        //     `POST /api/movement/open`（一息一请求的展开态层），**凝缩态或失败再回落 `/invite`**。
        //   为什么把开关放在这里、而"优先/回落"写在邀请链里：
        //     「邀谁同行 / 独自前往 / 自定义输入」三条岔口都汇合在 movement-dialog 的 `runInvite`，
        //     只有那里能"优先一次"而不复制选择器。若在本入口直接 import movement-layer 并调 `/open`，
        //     要么得把上面三岔口**复制一份**到面板里（雷定音明确反对重复造轮子），
        //     要么会丢掉"独自前往 / 自定义输入"两个既有出口（无人可邀时它们仍是唯一出路）。
        //   为什么没删旧的 `/invite`：凝缩态不建珠、旧珠（本批之前落的 11 万颗）仍要靠它展示/收尾。
        //
        // ★★V-22d（`TD-20261214-V22D-INVITEGATE`；2026-12-14 雷定音**丙案收掉**）：
        //   **对话展开中，本入口只给锁提示**。
        //   旧链的洞：点击 → `openMovementInviteDialog`（弹窗在 `moveToScene` 之前）⇒ 玩家选「邀 X 同行」
        //   会打 `/invite`，绕过 DLGLOCK（锁只加在 `moveToScene`/「独自前往」与 `/move`、`/time`）。
        //   ⇒ `isDialogueOpen()` 为真时：**不弹窗、不预检、不封珠、不调 `endDialogueAndGo`**，
        //     只弹 `DIALOGUE_MOVE_TIME_LOCK_TIP`（「对话中无法移动/推时，请先结束对话」）。
        //   ★丙案（结束并前往）在 `dialogue-service.js` 仍保留（`moveToScene` 等别处可能用），**本入口不接**。
        container.querySelectorAll('.adj-scene-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const targetSceneId = btn.dataset.sceneId;
                const adjacent = adjacentScenes.find(s => (s.sceneId || s.id) === targetSceneId);
                const targetSceneName = adjacent?.sceneName || adjacent?.name || '';
                if (state.layerMode === 'realm' || state._realmLoading) {
                    import('./realm-layer.js?v=91').then(m => m.showRealmParentToast()).catch(() => {});
                    return;
                }
                // ★V-22d：对话中 ⇒ **只提示**（spy 口径：`endDialogueAndGo`/弹窗/预检/封珠 全零调用）。
                if (isDialogueOpen()) {
                    showDialogueMoveTimeLockToast();   // 唯一文案出处 = dialogue-service.js `DIALOGUE_MOVE_TIME_LOCK_TIP`
                    return;
                }
                // 无对话 ⇒ 旧行为逐字：直接弹窗（弹层加载失败仍退回直接移动）。
                return openMovementInviteDialogFor(targetSceneId, targetSceneName);
            });
        });
    } catch (error) {
        console.error('[Panels] 加载场景面板失败:', error);
        container.innerHTML = '<div class="panel-error">场景加载失败</div>';
    }
}

/**
 * ★★TD-20260916-COMPANION-FIX S3：**舞台角色刷新唯一入口**（判例「唯一入口·不另造」）
 *
 * 语义：按**当前存档 + 当前场景**重取在场角色 → 写 `state.characters` / `currentParticipants` → 重渲染舞台。
 * 为什么要有它：同一段取数-写态-重渲染原先在**三处各写一遍**（`moveToScene` / `heartbeat-handler` /
 * 初始化），位置权威（同行位移 `runtimeState.characterStates[*].currentLocation`）上线后，
 * 同行/封珠/心跳三种"她已不在本场景"的变化都需要**同一条**刷新口径——各写一份必然漂移。
 *
 * 消费方（全部复用本函数，不得再各写一遍）：
 *   ① `moveToScene`（场景切换后）
 *   ② `heartbeat-handler.js`（心跳/时间推进后·角色日程移动）
 *   ③ `refreshAfterExternalMove`（同行成功后·后端已迁位）
 *   ④ `dialogue-service.js` 封珠成功后（NPC 去向可能把人带离本场景）
 *
 * 取场景口径：`state.currentSceneId`（应用内当前场景）优先，回退
 *   `state.save.data.worldState.currentLocation`（后端已迁位时的一致性兜底）。
 * 失败**静默降级**：告警后返回 `false`，保持舞台原样（**绝不整页 reload**——那会丢对话态）。
 *
 * @returns {Promise<boolean>} 是否完成了一次成功的重取+重渲染
 */
export async function refreshStageCharacters() {
    const currentSceneId = state.currentSceneId
        || state.save?.data?.worldState?.currentLocation
        || state.save?.worldState?.currentLocation
        || '';
    if (!currentSceneId || !state.gameId) return false;
    try {
        // ★2026-09-21：补传年月日（同 `loadScenePanel`）—— 只传 hour 会掉进后端旧口径。
        const gt = getGameTime();
        const charResult = await sceneApi.characters(currentSceneId, {
            gameId: state.gameId,
            saveId: state.saveId,
            hour: gt.hour, year: gt.year, month: gt.month, day: gt.day
        });
        const characters = charResult?.data?.characters || charResult?.data || [];
        const mapped = characters.map(c => ({
            _id: c.characterId || c.id,
            name: c.characterName || c.name,
            avatar: c.visual?.avatar || c.avatar,
            emotion: c.emotion,
            currentActivity: c.activity || c.currentActivity,
            currentScene: currentSceneId,
            ...c
        }));
        // ★★微收口（雷定音 2026-09-16）：「**这个不用自动切，而是交给用户来决定。**」
        //   ⇒ 系统**不该按人数自动改变对话模式**；模式归**用户**。
        //   ⇒ 此处原先的三支（≥2 ⇒ 'scene' / ==1 ⇒ 'single' / ==0 ⇒ 保留现值）**全撤**：
        //      刷新链只写 `characters` + `currentParticipants`，`dialogueMode` **保持现值不动**。
        //   ★刻意**不开"写同值"的口子**：下面 setState 里连 `dialogueMode` 键都**不出现**
        //      （否则后人读到"刷新在管模式"⇒ 早晚把三支加回来）。产品需求见回执·本批只登记不实现。
        //   ★开机默认值不属本批：`main.js:219` 仍写 'scene'（开机初值 ≠ 按人数自动切）。
        setState({
            characters: mapped,
            // QMZ-20260811-007：场景切换路径漏更新 currentParticipants ——
            // dialogue-service.js auto 判定依赖它计算 participantCount（>=2 才走导演链路）。
            // 此前仅 main.js 初始化路径填充（F5 后正常），地图/面板切场景后仍为初始 []，
            // 导致四角色场景误走 standard 链路。与 main.js:215 同构补全。
            currentParticipants: mapped.map(c => c._id || c.id || c.characterId).filter(Boolean)
            // ★微收口：`dialogueMode` 的写入**已从此处彻底移除**（既不算、也不写同值）
            //   —— 旧 S3「刷新纠正模式」因雷定音“交给用户来决定”而**废止**。
        });
        renderCharacters(mapped);
        return true;
    } catch (e) {
        console.warn('[Panels] 刷新舞台角色失败（静默降级）:', e.message);
        return false;
    }
}

/**
 * ★★DLGLOCK L-4/L-5（`TD-20261214-DLGLOCK` §一）：**移动入口唯一闸**。
 *
 * 【乙案锁】`isDialogueOpen()` 为真 ⇒ **原移动动作不执行**（不请求 `/move`、不切场景）。
 * 【丙案引导】把入口改为「**结束并前往**」：先**只读预检**（LK-8：失败不封珠、不移动），
 *   预检过才让玩家确认 → 走**手动收束轮同一条路** `closeCurrentDialogue('natural')` 封珠 →
 *   封珠成功后才执行原移动（复用下方 `moveToSceneNow`，不新造第二条移动链）。
 * 【位次】闸在 `playSceneTransition` / `saveApi.move` 之前（原动作零执行）。
 * ★地图窗跨窗路径（`main.js` 收 `navigate-request` → 本函数）也经同一闸；旧客户端由后端 409 兜。
 *
 * @param {string} targetSceneId
 */
export async function moveToScene(targetSceneId) {
    if (!state.saveId || !targetSceneId) return;
    // P2.5B D1：统一业务入口先于对话丙案与 playSceneTransition；realm 中直调同样零写。
    if (state.layerMode === 'realm' || state._realmLoading) {
        import('./realm-layer.js?v=91').then(m => m.showRealmParentToast()).catch(() => {});
        return;
    }
    if (isDialogueOpen()) {
        return endDialogueAndGo({
            precheck: () => precheckDialogueMove(targetSceneId),
            proceed: () => moveToSceneNow(targetSceneId)
        });
    }
    return moveToSceneNow(targetSceneId);
}

/**
 * ★DLGLOCK LK-8：丙案「结束并前往」的**只读预检**（不落库、不发写请求）。
 *
 * 预检项（对应后端 `/move` 会在副作用前拒掉的那些闸，提前在**封珠之前**问清）：
 *   ① 存档/位置/时辰齐（否则连行程耗时都算不出）；
 *   ② 目的地可解析（`GET /scenes/detail/:sceneId`，只读）；
 *   ③ 不是"域"（D-6 判据：`depth>=4` 才是可站立地点；`depth<4` 后端会 400 `TARGET_NOT_PLACE`）；
 *   ④ 目的地存在（404 ⇒ 后端会 404）。
 * ★任何一项不过 ⇒ 返回 `{ok:false, reason}`，调用方**不封珠、不移动**（LK-8）。
 * ★读取失败（网络/未知）⇒ 按预检失败处置（宁可不封，也不先封了再发现走不了——防不可逆）。
 *
 * @param {string} targetSceneId
 * @returns {Promise<{ok:boolean, reason?:string}>}
 */
async function precheckDialogueMove(targetSceneId) {
    if (!state.saveId) return { ok: false, reason: '当前没有可用的存档' };
    const fromSceneId = state.currentSceneId || state.save?.data?.worldState?.currentLocation || '';
    if (!fromSceneId) return { ok: false, reason: '当前位置未知，无法计算行程' };
    if (!state.save?.data?.worldState?.gameTime) return { ok: false, reason: '存档缺时辰，无法结算行程耗时' };
    if (!state.gameId) return { ok: false, reason: '缺少世界标识，无法校验目的地' };
    try {
        const detail = await sceneApi.get(targetSceneId, { gameId: state.gameId });
        const scene = detail?.data || detail;
        if (!scene || !(scene.sceneId || scene._id)) {
            return { ok: false, reason: '目的地无法解析' };
        }
        // 与后端 `SceneTopologyService.assertPlaceTarget` 同判据（D-6 P1.5）：depth>=4 = 地点；
        //   缺 depth = 证件不完整（后端会 503 `check-error`）⇒ 预检按**不过**处置（宁可不封，防不可逆）。
        if (!Number.isInteger(scene.depth)) {
            return { ok: false, reason: '目的地证件不完整（缺层级），暂无法校验' };
        }
        if (scene.depth < 4) {
            return { ok: false, reason: '目的地是“域”，不能作为落脚处' };
        }
        return { ok: true };
    } catch (e) {
        const notFound = e && (e.status === 404 || e.statusCode === 404);
        return { ok: false, reason: notFound ? '目的地不存在' : `目的地暂无法校验（${(e && e.message) || '读取失败'}）` };
    }
}

/**
 * 原移动动作（TD-20260915-MOVEMENT-UI S1「独自前往」的既有实现，本批**未改其行为**；
 * 只把函数体从 `moveToScene` 移到这里，作为丙案封珠成功后复用的「原函数」）。
 * @param {string} targetSceneId
 */
async function moveToSceneNow(targetSceneId) {
    if (!state.saveId || !targetSceneId) return;
    const fromSceneId = state.currentSceneId;

    // P1-4: 获取切换时要闪现的卦象名称（优先用目标场景主卦，否则用当前 HUD 卦象）
    let transitionHex = state.currentCelestialData?.hexagram?.name ||
        state.currentCelestialData?.celestial?.composite?.hexagram ||
        state.save?.data?.worldState?.currentHexagram || '???';

    try {
        await playSceneTransition(transitionHex, async () => {
            const moveResult = await saveApi.move(state.saveId, targetSceneId);
            // 刷新存档以获取新的 worldState
            const saveResult = await saveApi.get(state.saveId);
            const save = saveResult?.data || saveResult;
            if (!save) return;

            setState({ save, currentSceneId: targetSceneId });

            // 刷新舞台角色与 HUD —— ★S3：走**唯一入口**（不再在此内联第二份）
            await refreshStageCharacters();

            // TD-20260703-01: 处理 timeEngine 产生的心跳事件（角色日程移动等）
            try {
                await handleHeartbeatEvents(moveResult?.data?.heartbeatEvents || []);
            } catch (heartbeatErr) {
                console.warn('[Panels] 处理心跳事件失败:', heartbeatErr.message);
            }

            await refreshCelestialData();
            updateHUD();

            // P1-2: 场景切换后天象/卦象变化，触发角色头顶卦象角标闪烁
            triggerYaoChangeBlink();

            if (window.MapChannel) {
                window.MapChannel.broadcast('scene-moved', {
                    fromSceneId: fromSceneId,
                    toSceneId: targetSceneId,
                    // HJVP2.3 Z4（到站活链·衍生①兑现）：附后端 move 响应在手的到站氛围合成值
                    // （userSaves.js :901 arrivalAtmosphere·与 S45 针同源同值），map-window 订阅端写 #mapHeaderAtmosphere
                    arrivalAtmosphere: moveResult?.data?.arrivalAtmosphere || ''
                });
            }

            // 刷新场景面板：内部会统一设置 state.currentScene 与背景 CG。
            // FIX-2026-0802: 场景切换后重渲染入场旁白（此前只在初次 load 渲染一次，
            // 切到任何场景旁白都停留在初始场景）。loadScenePanel 异步设置 currentScene，
            // 待其完成后刷新旁白。
            Promise.resolve(loadScenePanel()).finally(() => refreshOpeningNarration());

            // ★2026-12-20（长距 /move 黑屏·两段式）：/move 回包时后台 WorldSettlementService 还在跑
            //   EvolutionEngine + 日/月/年凝练。不等它（不再黑屏）：回包先照常切场；
            //   这里挂一个不遮屏的进度徽标 + 轮询 world-state.worldSettling，落定后再补一次刷新。
            if (moveResult?.data?.worldSettling === true) {
                watchWorldSettling(state.saveId, {
                    onSettled: async () => {
                        await refreshStageCharacters();
                        await refreshCelestialData();
                        updateHUD();
                    }
                });
            }
        });
    } catch (error) {
        console.error('[Panels] 场景切换失败:', error);
        alert('场景切换失败：' + (error.message || '未知错误'));
    }
}

/**
 * TD-20260915-MOVEMENT-UI S1/S2：**后端已迁位置**后的前端刷新
 *
 * 玩家侧同行（`/movement/invite` agree · `/movement/respond` followed）由后端自己写
 * `worldState.currentLocation`（routes/movement.js:83 / :207）⇒ 前端**不得**再调 `saveApi.move`
 * （双写会造两次位置变更·施工令 S1-3）。此处只做「追上后端已发生的事实」：
 *   ① **单点** `refreshStageCharacters()` —— 重取在场角色 → 写 `state.characters` /
 *      `currentParticipants` → 重渲染舞台（判例「唯一入口·不另造」）；
 *      ★微收口：`dialogueMode` **不在刷新链管辖内**（雷定音「交给用户来决定」）。
 *   ② `loadScenePanel()` —— 场景详情 / 背景 CG / 旁白；
 *   ③ 广播地图。
 * 不碰时间推进、不碰 `moveToScene` 行为。
 *
 * ★★E2③（PRESENCE-UNIFY 终核·P3）：**同行后原先不走单点** —— 旧实现只调 `loadScenePanel()`，
 *   而后者内部**自写一份** `state.characters` / `currentParticipants`
 *   ⇒ 同行落到“两处各写一份在场集”的裂缝（P3 指出的真缺口）。
 *   现：同行后**一律先走单点** `refreshStageCharacters()`，再让 `loadScenePanel()` 只做场景面。
 *   ★微收口（雷定音）：在场集走单点 ≠ 模式跟着变 —— `dialogueMode` **不由刷新链改写**。
 *
 * @param {string} targetSceneId 新场景 id（后端已写入；用于地图广播）
 */
export async function refreshAfterExternalMove(targetSceneId = '') {
    const toSceneId = targetSceneId
        || state.currentSceneId
        || state.save?.data?.worldState?.currentLocation
        || '';
    try {
        // 存档刷新：与 `moveToScene:452` 同构（后端已迁位 ⇒ 前端那份 save 是旧的）。
        // 同时把 `state.currentSceneId` 与后端事实对齐 —— 否则单点会按**旧场景**取在场集。
        try {
            const saveResult = await saveApi.get(state.saveId);
            const save = saveResult?.data || saveResult;
            if (save) setState({ save, currentSceneId: toSceneId || state.currentSceneId });
        } catch (e) {
            console.warn('[Panels] 同行后刷新存档失败（继续按既有 save 刷新）:', e.message);
            if (toSceneId) setState({ currentSceneId: toSceneId });
        }
        // ① 单点：在场角色集 + currentParticipants 一律经此刷新（不得再在别处各写一份）；
        //      `dialogueMode` **不在其内** —— 模式归用户（雷定音），刷新链不得按人数自动切
        await refreshStageCharacters();
        // ② 场景面板：内部统一设 `state.currentScene` 与背景 CG，并在完成后补入场旁白
        Promise.resolve(loadScenePanel()).finally(() => refreshOpeningNarration());
        if (window.MapChannel && state.saveId) {
            window.MapChannel.broadcast('scene-moved', {
                fromSceneId: '',
                toSceneId,
                arrivalAtmosphere: ''
            });
        }
    } catch (error) {
        console.warn('[Panels] 同行后刷新场景失败（静默）:', error.message);
    }
}

// ===== 角色面板 =====
// 批3（TD-20261230-FRONTEND-SB3）：角色栏迁入共用名录容器（directory/character-adapter.js）。
//   - 一级：行式全量列表（玩家角色置顶 + 按势力分组 + 搜索 + 同场景/重要度置顶）；不做认识度门控、不藏人
//   - 二级：点行进入详情页；现有详情卡各区块原样迁入（.character-portrait / .selected-character-card）
//   - 写口与外链层原样保留：W-1/W-2（#constitution-edit-btn → DHConstitution.open）、
//     W-3（本文件顶部 document 级 click 委托）、L-1（#char-chron-entry → openCharacterChronicle 独立弹窗）
//   - 玩家角色只读：点它只看详情，不动 state.currentCharacterId（对话对象）
export async function loadCharacterPanel() {
    const container = document.querySelector('#panel-character .panel-body');
    if (!container) return;

    container.innerHTML = '<div class="panel-loading">加载角色中…</div>';

    try {
        const gameId = state.gameId;
        const saveId = state.saveId;
        if (!gameId) {
            container.innerHTML = '<div class="panel-empty">暂无角色数据</div>';
            return;
        }

        const playerSceneName = (state.currentScene && (state.currentScene.name || state.currentScene.sceneName)) || '你所在之处';
        const context = {
            gameId,
            saveId,
            currentSceneId: state.currentSceneId || '',
            playerSceneName
        };
        const directory = createCharacterDirectory(context, {
            onRosterLoaded(raw, ctx) {
                try {
                    const merged = mergeCharacterRoster(raw, ctx);
                    // ★玩家角色身份锚：端详的认出者恒为玩家角色（不随面板选中变化）
                    if (merged.playerCharacterId) {
                        setState({ playerCharacterId: String(merged.playerCharacterId) });
                    }
                    // 缓存全部角色基础信息（不覆盖舞台 state.characters，避免不在场角色误入舞台）
                    const cache = new Map(state.characterCache);
                    for (const ch of merged.characters) {
                        const id = ch && (ch._id || ch.id || ch.characterId);
                        if (id) cache.set(String(id), ch);
                    }
                    setState({ characterCache: cache });
                    // 默认选中第一个，或保持之前选中（旧行为）
                    let selectedId = state.selectedCharacterId;
                    if (!selectedId || !merged.characters.find(c => String(c && (c._id || c.id)) === String(selectedId))) {
                        const first = merged.characters[0];
                        selectedId = first ? (first._id || first.id) : null;
                        if (selectedId) setState({ selectedCharacterId: String(selectedId) });
                    }
                } catch (e) {
                    console.warn('[Panels] 角色名录内存态同步失败（静默降级）:', e.message);
                }
            },
            thumbStyle(item) {
                const name = (item && item.name) || '无名';
                const id = item && item.id;
                const cached = (state.characterCache && typeof state.characterCache.get === 'function' && id)
                    ? state.characterCache.get(String(id))
                    : null;
                const rawChar = cached || item || {};
                const portraitUrl = getCharacterPortraitUrl(rawChar, rawChar.emotion || '平静') || getCharacterAvatarGradient(name);
                return isImageUrl(portraitUrl)
                    ? "background-image:url('" + portraitUrl + "');background-size:350% auto;background-position:center 12%"
                    : 'background:' + portraitUrl;
            },
            renderDetail(item, detailEl) {
                renderCharacterPanelContent(detailEl, item && item.id);
            }
        });
        await directory.mount(container);
    } catch (error) {
        console.error('[Panels] 加载角色面板失败:', error);
        container.innerHTML = '<div class="panel-error">角色加载失败</div>';
    }
}

// 批3：二级详情页渲染（原 renderCharacterPanelContent 的详情卡区块原样迁入；不再输出头像网格）
async function renderCharacterPanelContent(detailContainer, selectedId) {
    if (!detailContainer || !selectedId) return;
    const detailId = String(selectedId);
    const token = (Number(detailContainer.__charDetailToken) || 0) + 1;
    detailContainer.__charDetailToken = token;
    const isStale = () => detailContainer.__charDetailToken !== token || detailContainer.isConnected === false;

    // 选中态写内存（旧行为）；玩家角色亦同——不触碰 state.currentCharacterId（对话对象）
    setState({ selectedCharacterId: detailId });

    // 获取选中角色详情（兜底基 = 列表/缓存原始数据；玩家角色详情 404 时走既有回落）
    let detail = {};
    try {
        if (state.characterCache && typeof state.characterCache.get === 'function') {
            detail = state.characterCache.get(detailId) || {};
        }
    } catch (_) { detail = {}; }
    try {
        const detailResult = await characterApi.get(detailId, { saveId: state.saveId });
        detail = detailResult?.data || detailResult || detail;
    } catch (e) {
        console.warn('[Panels] 获取角色详情失败，使用列表数据:', e.message);
    }
    if (isStale()) return;

    const name = detail.name || '无名';
    const stateInfo = detail.state || detail._state || {};
    const congenital = detail.congenital || {};
    const hexagramName = congenital.hexagram?.name || detail.hexagram || '未卜';
    const fiveElements = congenital.fiveElements || {};
    const yuanxiang = detail.yuanxiang ?? detail.resonance ?? 0.5;
    // ★2026-09-24（雷「相识标签估计是个死代码……现在其实可以用上了」）：
    //   后端详情已带 `acquaintance`（acquaintanceService 单入口·玩家珠串经历计数 v0）——
    //   有 ⇒ 以真实判定为准（标签与缘相点同源）；无（旧后端/无档）⇒ 回落旧映射（假活态·登记待换源）。
    // ★TD-20260926-COGGATE（N-1 认知闸·P0 定夺⑤）：relationTag 语义源切 `cognition` 三态——
    //   `detail.cognition?.state`（初见/闻名/相识）→ 无键回落 acquaintance.tag → 旧映射（回落支保留·判例㉓）。
    const acquaintance = detail.acquaintance || null;
    const cognitionState = detail.cognition?.state || null;
    const relationTag = cognitionState || (acquaintance ? acquaintance.tag : mapYuanxiangToRelation(yuanxiang));
    // 缘相点与标签同源（★三态梯度：初见 0 · 闻名 1 · 相识 2——点是"见没见过/听没听说"的身份锚指示，
    //   不是缘分深浅；缘分深浅=卦象共振·接真缘相干涉候雷另议）。
    // ★N-1 缘相点值口径（2026-09-27 雷定音「闻名先取 1 可接受，但要做好备注和注释」）：
    //   **0/1/2 是"身份距离"的三档刻度，不是数值化声望**——初见（素未谋面·连名号都不知）0；
    //   闻名（听过其名/称号·未识其人）居中间档 1；相识（见过面）2。取 1 而非 3 的理由：
    //   旧映射里"相识"=2、"知己"=3 曾是**关系深浅**刻度（已退役·会典 90 §三），闻名是**身份锚**，
    //   必须落在"没见过"与"见过"之间——它是"半个知道"，不是"更深一层的关系"。
    //   ⚠改动此值属体验口径变更：须雷点头（本值即雷 09-27 认可值），并同步会典 90 §五 与 TEST-GUIDE F-N1-4。
    const dotOverride = cognitionState
        ? (cognitionState === '相识' ? 2 : (cognitionState === '闻名' ? 1 : 0))
        : (acquaintance ? (acquaintance.tag === '相识' ? 2 : 0) : null);
    // ★M10-3（2026-11-01）· 三本账在前端的投影（**只加注释**；不改 fallback 顺序/不删级——改序属体验口径变更，须雷点头）：
    //   本链共 **8 级**（`panels.js:690-704`；705 的 `'未知位置'` 是常量兜底，不计级）：
    //   L1 currentScene（本地/它路，生产者未证）→ L2 currentLocationName（列表·M9 后=账A优先）→
    //   L3 currentLocation（列表 sceneId）→ L4 location（生产者未证）→
    //   L5 detail.currentScene（详情·生产者未证）→ L6 detail.currentLocationName（详情·同源第二入口）→
    //   L7 detail.currentLocation（详情 sceneId）→ L8 detail._state?.currentLocation（账E，恒空）。
    //   ★M9 后：L1 空且 L2 命中 ⇒ **L3~L7 全成不可达死级 + L8 退化为"全空时无效兜底"**。
    //   ★纪律：本链只读后端回包（不自行读账/库）；新增展示走后端 additive 键，不在此改序。
    const rawScene = stateInfo.currentScene
      || stateInfo.currentLocationName
      || stateInfo.currentLocation
      || stateInfo.location
      || detail.currentScene
      || detail.currentLocationName
      || detail.currentLocation
      || detail._state?.currentLocation
      || '未知位置';
    // GW-013 工序4/消费暗卫：兜底值若仍是 sceneId 路径（含 /），按铁律不直显拼音
    const currentScene = typeof rawScene === 'string' && rawScene.includes('/') ? '未知位置' : rawScene;
    const emotion = stateInfo.emotion || detail.emotion || '平静';
    const activity = stateInfo.currentActivity || stateInfo.activity || '在此地静候';
    const portraitUrl = getCharacterPortraitUrl(detail, emotion) || getCharacterAvatarGradient(name);
    const cardPortraitUrl = getCharacterPortraitUrl(detail, emotion) || getCharacterAvatarGradient(name);
    const isPortraitImage = isImageUrl(portraitUrl);
    const isCardImage = isImageUrl(cardPortraitUrl);
    const portraitBgStyle = isPortraitImage ? `background-image:url('${portraitUrl}');background-size:cover;background-position:center top;opacity:0.85` : `background:${portraitUrl}`;
    const cardAvatarStyle = isCardImage
        ? `background-image:url('${cardPortraitUrl}');background-size:350% auto;background-position:center 12%`
        : `background:${cardPortraitUrl}`;

    // 经历珠 + 后天形相（Y-P3-★2A 雷定音 2026-08-22：面板专用端点 /chronicle/experiences/panel：
    // condensedText + 爻位 + 变卦 from→to + houtian 形相层；端点带「经历-面板消费」生产针）
    // MASTER-20260915-CHARCHRONICLE 批一：面板只留**计数与入口**——显影全文/经历珠列表
    // 移入角色志弹窗（character-chronicle/）。数据仍在此一次取好并透传给弹窗：零重复请求。
    let panelData = {};
    let houtianData = detail.acquired?.houtian || null;   // 兜底：角色详情投影（P3 关1）
    try {
        const panelResult = await chronicleApi.experiencesPanel(state.gameId, {
            saveId: state.saveId,
            characterId: detailId
        });
        if (isStale()) return;
        panelData = panelResult?.data || {};
        if (panelData.houtian) houtianData = panelData.houtian;
    } catch (e) {
        console.warn('[Panels] 加载经历珠失败:', e.message);
    }
    const houtianHtml = renderHoutianSummary(houtianData);

    // ★D7c（Y-6 体质格·只读展示）：档级体质行（GET /constitution）；无绑定/失败 ⇒ 零显示
    let constitutionText = '';
    let constitutionItems = [];
    try {
        if (state.saveId && detailId) {
            const r = await saveApi.constitution(state.saveId, detailId);
            if (isStale()) return;
            constitutionText = String(r?.data?.text || r?.text || '').trim();
            constitutionItems = Array.isArray(r?.data?.items) ? r.data.items : [];
        }
    } catch (e) {
        console.warn('[Panels] 体质格读取失败（静默降级）:', e.message);
    }

    // 本命 → 当前变卦（一行小字对照；无变化则不出行，不构造假值）
    const currentHexagram = detail.acquired?.currentHexagram || '';
    const currentHexagramNote = (currentHexagram && currentHexagram !== hexagramName)
        ? `<div class="acquired-change-note">${escapeHtml(hexagramName)} → ${escapeHtml(currentHexagram)}</div>`
        : '';

    // 概要链文案：变爻实值条数 / 经历珠条数
    // - 变爻 N 处 = yaoHistory 中带 changedYao 的实值条目数（空壳伪记录不计，同 render.js 判据）
    // - 无实值变爻但有显影 → 「形相微动 N 爻」；皆无 → 「卦象未动」
    // - 经历珠端点 limit=10（批一）⇒ 满 10 时如实显示「10+」，不虚报总数（判例：部分成功如实回报）
    const experiences = panelData.experiences || [];
    const realYaoChanges = (detail.acquired?.yaoHistory || [])
        .filter(h => Array.isArray(h?.changedYao) && h.changedYao.length).length;
    const manifestationCount = Object.keys(detail.acquired?.manifestations || houtianData?.manifestations || {}).length;
    let yaoCountLabel = '卦象未动';
    if (realYaoChanges > 0) yaoCountLabel = `变爻 ${realYaoChanges} 处`;
    else if (manifestationCount > 0) yaoCountLabel = `形相微动 ${manifestationCount} 爻`;
    const expCountLabel = experiences.length
        ? `经历 ${experiences.length}${experiences.length >= 10 ? '+' : ''} 珠`
        : '尚无经历';
    // 序章演出期间不开深读层：避免与全屏序章遮罩抢层级。
    // ★判据必须用 DOM 实时信号（遮罩存在=正在演出），**不可**读 state.save.data.intro.seen——
    // 序章跳过后只落库、不刷新内存 state（Playwright ★2A-1 实测钓出：跳过序章后内层仍见 seen:false
    // ⇒ 概要链被误判为「尚未可察」而消失）。
    const introPlaying = !!document.getElementById('prologue-overlay');
    const chronicleEntryHtml = introPlaying
        ? '<div class="char-chron-empty">尚未可察</div>'
        : `
            <button class="char-chron-entry" type="button" id="char-chron-entry">
                <span class="char-chron-entry-title">察其迹</span>
                <span class="char-chron-entry-counts">${escapeHtml(yaoCountLabel)} · ${escapeHtml(expCountLabel)}</span>
                <span class="char-chron-entry-arrow">›</span>
            </button>
    `;


    if (isStale()) return;
    detailContainer.innerHTML = `
        <div class="character-portrait">
            <div class="portrait-bg" style="${portraitBgStyle}"></div>
            <div class="portrait-name-tag">${escapeHtml(name)}</div>
        </div>
        <div class="selected-character-card">
            <div class="char-card-header">
                <div class="char-card-avatar" style="${cardAvatarStyle}">${name.charAt(0)}</div>
                <div class="char-card-info">
                    <div class="name">${escapeHtml(name)}</div>
                    <div>${escapeHtml(emotion)} · ${escapeHtml(currentScene)}</div>
                </div>
            </div>
            <div class="yuanxiang-bar">
                <span>缘相</span>
                <div class="resonance-dots">${renderResonanceDots(yuanxiang, dotOverride)}</div>
                <span class="relation-tag">${escapeHtml(relationTag)}</span>
            </div>
            <div class="birth-hexagram">
                <div class="section-label">本命卦象</div>
                <div class="hexagram-display">
                    <div class="hexagram-yao">${renderYaoLines(hexagramName)}</div>
                    <span class="hexagram-name">${escapeHtml(hexagramName)}</span>
                </div>
                ${currentHexagramNote}
            </div>
            <div class="five-elements">
                <div class="section-label">五行旺衰</div>
                ${renderFiveElements(fiveElements)}
            </div>
            <div class="birth-hexagram"><div class="section-label">近身应物 <button type="button" class="constitution-edit-btn" id="constitution-edit-btn" title="编辑档级近身应物">编辑</button></div>${constitutionText ? `<div class="constitution-text">${escapeHtml(constitutionText.replace(/^【体质】/, ''))}</div>` : '<div class="constitution-text constitution-empty">未绑定</div>'}${constitutionItems.length ? `<div class="constitution-items">${constitutionItems.map((it) => `<span class="constitution-item">${escapeHtml(it.name || it.objectId)}${it.formType ? `（${escapeHtml(it.formType)}${it.hexagramName ? '·' + escapeHtml(it.hexagramName) : ''}）` : ''}${examineTestToolEnabled() ? `<button type="button" class="constitution-examine-btn is-test-tool" data-object-id="${escapeHtml(it.objectId)}" data-object-name="${escapeHtml(it.name || it.objectId)}" title="【测试工具】给玩家角色写一颗认出珠（出厂面不出现）">测试·端详</button>` : ''}</span>`).join('')}</div>` : ''}</div>
            ${houtianHtml ? `<div class="houtian-section"><div class="section-label">后天形相</div>${houtianHtml}</div>` : ''}
            <!-- N-32 消费锚点保活（MASTER-20260915-CHARCHRONICLE 批一）：
                 #character-experiences 是 SPEC-20260730-PROMPT-CONTRACT 登记的「经历珠-面板消费」锚点
                 （promptAuditService.js:168 · Playwright tests/yao-panel-experiences.spec.js 断言其存在与文案）。
                 批一把经历珠**列表**迁入角色志弹窗，但锚点容器与「经历珠」标签**原地保留**——
                 面板仍实拉 /experiences/panel（供计数与弹窗透传），契约语义不变。 -->
            <div class="recent-chronicles" id="character-experiences">
                <div class="section-label">经历珠</div>
                ${chronicleEntryHtml}
            </div>
            <div class="current-state">
                ${escapeHtml(activity)}
            </div>
        </div>
    `;

    // 角色志入口（深读层）——把在手的角色详情与经历数据透传；批二起另传 gameId/saveId
    // 供弹窗内「经历/独白」页签懒加载（变爻页签仍零请求）
    const entryBtn = detailContainer.querySelector('#char-chron-entry');
    if (entryBtn) {
        entryBtn.addEventListener('click', () => {
            openCharacterChronicle({
                character: detail,
                panelData,
                hexagramName,
                gameId: state.gameId,
                saveId: state.saveId
            });
        });
    }

    // ★D7d（Y-6 体质格·编辑入口）：游戏内角色面板（上下文最全：当前档+角色）
    const constEditBtn = detailContainer.querySelector('#constitution-edit-btn');
    if (constEditBtn) {
        constEditBtn.addEventListener('click', () => {
            if (!window.DHConstitution) { console.warn('[Panels] 体质编辑器未加载'); return; }
            window.DHConstitution.open({
                gameId: state.gameId,
                saveId: state.saveId,
                characterId: detailId,
                characterName: name,
                onSaved: () => renderCharacterPanelContent(detailContainer, detailId)
            });
        });
    }
}

// ===== 势力面板（TD-MAINFACTION-20260910·玩家视角三闸门） =====
// 批1（TD-20261219-FRONTEND-SB1）：以下 renderFactionRelationItem / renderFactionRelations /
// renderFactionSummaryHtml / renderMyFactionCard / renderKnownFactionCard 五个旧渲染函数，
// 自批1 起不再被 loadFactionPanel 调用（保留为未调用死代码，不删不改，待清理批处理）。

// 甲层·明面关系一行（relationType + targetFactionName·用名非ID）——丙层内情（constraints）后端已过滤不达前端
// 复用既有 .chronicle-tl-item 样式；置于折叠头内时由 .faction-summary 收敛为胶囊（样式见 panels.css 末）
function renderFactionRelationItem(rel) {
    const type = rel.relationType || '未明';
    const target = rel.targetFactionName || '未知势力';
    return `<div class="faction-relation-item chronicle-tl-item">${escapeHtml(type)} · ${escapeHtml(target)}</div>`;
}

// 甲层·明面关系块——**放进折叠头（summary）**：明面关系属甲层（世人皆知的公开信息），
// 收起时也必须看得见；谱系/成员才是收起隐藏的乙层内容（见 renderMyFactionCard / renderKnownFactionCard）。
function renderFactionRelations(relations, emptyText) {
    const items = (relations || []).length
        ? relations.map(renderFactionRelationItem).join('')
        : `<div class="panel-empty">${escapeHtml(emptyText)}</div>`;
    return `<div class="faction-relations chronicle-timeline"><span class="faction-rel-lead">关系</span>${items}</div>`;
}

// 折叠头（summary）——**甲层公开信息全收于此**：势力名 + 类型 +（我方徽记）+ 首领名号 + 明面关系。
// 故"收起也能看清格局"：不与乙层（谱系/成员）混在一起。
function renderFactionSummaryHtml(opts) {
    const leader = opts.leader || {};
    const leaderLine = `${escapeHtml(leader.name || '（首领未定）')}${leader.title ? `〔${escapeHtml(leader.title)}〕` : ''}`;
    const badge = opts.badge ? `<span class="faction-badge">${escapeHtml(opts.badge)}</span>` : '';
    return `
        <summary class="faction-summary">
            <div class="faction-title-row">
                <span class="faction-name">${escapeHtml(opts.factionName || '未知势力')}</span>
                <span class="faction-type">${escapeHtml(opts.factionType || '类型未定')}</span>
                ${badge}
                <span class="faction-fold-mark" aria-hidden="true">▸</span>
            </div>
            <div class="faction-leader">首领：${leaderLine}</div>
            ${renderFactionRelations(opts.relations, opts.relationsEmpty)}
        </summary>
    `;
}

// 我方势力卡（乙层全给：首领+称号 / 谱系链 / 成员+称号 / 势力关系）
// 折叠：<details open> 默认展开（我方是玩家日常最关心的，展开省一次点击）
function renderMyFactionCard(faction) {
    const roles = (faction.memberRoles || []).map(r => r.name).filter(Boolean);
    const rolesHtml = roles.length
        ? `<div class="faction-roles-chain">${escapeHtml(roles.map((n, i) => `${i + 1}.${n}`).join(' › '))}</div>`
        : '<div class="faction-roles-chain">谱系未立</div>';
    const members = faction.members || [];
    const membersHtml = members.length
        ? members.map(m => `<div class="faction-member">${escapeHtml(m.name || '无名')}${m.title ? `〔${escapeHtml(m.title)}〕` : ''}</div>`).join('')
        : '<div class="panel-empty">暂无成员</div>';

    return `
        <details class="faction-card faction-card-self selected-character-card" open>
            ${renderFactionSummaryHtml({
                factionName: faction.factionName,
                factionType: faction.factionType,
                leader: faction.leader,
                badge: '我方',
                relations: faction.relations,
                relationsEmpty: '暂无明面关系'
            })}
            <div class="faction-body">
                <div class="section-label">谱系</div>
                ${rolesHtml}
                <div class="section-label">成员</div>
                <div class="faction-members">${membersHtml}</div>
            </div>
        </details>
    `;
}

// 他方势力卡（公开层·甲：名/类型/首领名号/明面关系；乙层谱系与成员称号后端已按闸门屏蔽）
// 折叠：默认**收起**（势力一多时只列甲层·避免全混在一起；要细节再展开）
function renderKnownFactionCard(faction) {
    // TD-INTELSPREAD-A：乙层闸门已落闸——后端按「闻名∨经历」放行谱系、按「经历」放行成员称号；
    // 此处消费侧只管渲染：title 在则带〔称号〕，不在则只名（未经历者无名）。
    // TD-FACTIONREL-A：散修=无中心势力（会典74 第八条·观众席）——无谱系无成员，给专属空态而非空白卡
    const isRogue = !!faction.isRogueCollective;
    const knownMembers = (faction.members || []).map(m =>
        escapeHtml(m.name || '无名') + (m.title ? `〔${escapeHtml(m.title)}〕` : '')).join(' · ');
    const knownRoles = (faction.memberRoles || []).map((r, i) => `${i + 1}.${escapeHtml(r.name || '')}`).join(' › ');
    const rogueEmpty = '<div class="panel-empty">天下散修，不可胜数——无中心，无座次，观众席上看大势。</div>';

    return `
        <details class="faction-card faction-card-public selected-character-card">
            ${renderFactionSummaryHtml({
                factionName: faction.factionName,
                factionType: faction.factionType,
                leader: faction.leader,
                relations: faction.relations,
                relationsEmpty: '未知关系'
            })}
            <div class="faction-body">
                ${knownRoles ? `<div class="section-label">谱系</div><div class="faction-roles-chain">${knownRoles}</div>` : ''}
                ${knownMembers
                    ? `<div class="section-label">成员</div><div class="faction-members-known">闻其名者：${knownMembers}</div>`
                    : (knownRoles ? '' : (isRogue ? rogueEmpty : '<div class="panel-empty">其组织细节未闻（他方不泄谱系与成员称号）</div>'))}
            </div>
        </details>
    `;
}

/**
 * 势力面板加载（玩家视角·单一入口 GET /api/factions/panel）
 * 数据源：factionPanelService（内部复用 relationNetService 单入口）——三闸门已在后端完成：
 *   甲·世界公开全给 / 乙·我方全给·他方仅一般结构 / 丙·经历关系（内情/身份桥）不给。
 * 空态与失败降级均有提示（宁缺勿破）。
 * 批1（TD-20261219-FRONTEND-SB1）：改由「共用名录容器 + 势力适配器」承载（分组折叠 / 搜索 / 二级详情 /
 *   返回恢复位置）；宿主、导出名与空态/错误文案原样保留；每次打开仍只发一次 GET /api/factions/panel。
 */
export async function loadFactionPanel() {
    const container = document.querySelector('#panel-faction .panel-body');
    if (!container) return;

    container.innerHTML = '<div class="panel-loading">加载势力中…</div>';

    try {
        const gameId = state.gameId;
        const saveId = state.saveId;
        if (!gameId) {
            container.innerHTML = '<div class="panel-empty">暂无势力数据</div>';
            return;
        }

        // 批1：名录容器接线（建容器 + 势力适配器；空态「此界尚未立势力 / 暂无势力数据」与错误「势力加载失败」文案由容器/适配器承载）
        const directory = createFactionDirectory({ gameId, saveId });
        await directory.mount(container);
    } catch (error) {
        console.error('[Panels] 加载势力面板失败:', error);
        container.innerHTML = '<div class="panel-error">势力加载失败</div>';
    }
}

// ===== 经历面板 =====

export async function loadExperiencePanel() {
    const container = document.querySelector('#panel-experience .panel-body');
    if (!container) return;

    container.innerHTML = '<div class="panel-loading">加载经历中…</div>';

    try {
        const gameId = state.gameId;
        const saveId = state.saveId;
        if (!gameId || !saveId) {
            container.innerHTML = '<div class="panel-empty">暂无经历数据</div>';
            return;
        }

        const time = getGameTime();
        const result = await chronicleApi.timeline(gameId, {
            saveId,
            limit: 5,
            year: time.year,
            month: time.month,
            day: time.day,
            hour: time.hour
        });

        const items = result?.data?.items || result?.data?.timeline || result?.data || [];
        if (items.length === 0) {
            container.innerHTML = '<div class="panel-empty">暂无经历</div>';
            return;
        }

        const timelineHtml = items.slice(0, 5).map(item => {
            const date = item.dateLabel || `${item.year || time.year}年${item.month || time.month}月${item.day || time.day}日`;
            const rawText = item.summary || item.text || item.content || '一段经历';
            // 摘要化：优先使用后端 summary；否则截断长文本并统一句号
            const text = item.summary
                ? rawText
                : (rawText.length > 60 ? rawText.slice(0, 60).replace(/[，。！？\s]+$/g, '') + '……' : rawText);
            const actor = item.actorName || item.ownerName || '';
            return `
                <div class="chronicle-tl-item">
                    <div class="tl-date">${escapeHtml(date)}</div>
                    <div class="tl-text">${escapeHtml(text)}${actor ? `<span class="tl-actor">${escapeHtml(actor)}</span>` : ''}</div>
                </div>
            `;
        }).join('');

        container.innerHTML = `
            <div class="chronicle-timeline">
                ${timelineHtml}
            </div>
        `;
    } catch (error) {
        console.error('[Panels] 加载经历面板失败:', error);
        container.innerHTML = '<div class="panel-error">经历加载失败</div>';
    }
}

// ===== 设置面板：余额 / 最近一次回答用量展示（★2026-12-23 轻量版）=====
// 只读展示用的纯格式函数；数值来源：后端 /user/settings/ai-config/balance 与 /api/dialogue 回包 usage。
// 注意：这些数字都**不是**上下文预算（450000）；余额是账户的钱，usage 是本次实际 tokens。

function _fmtTokenNumber(n) {
    if (n === null || n === undefined || n === '') return '—';
    const num = Number(n);
    if (!Number.isFinite(num)) return '—';
    return String(Math.trunc(num)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function _fmtUsageTime(iso) {
    const d = iso ? new Date(iso) : null;
    if (!d || Number.isNaN(d.getTime())) return '';
    const pad = (x) => String(x).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function buildLastAiUsageHtml(usage) {
    if (!usage || typeof usage !== 'object') {
        return '<span class="settings-muted">还没有记录。发一条消息后回到设置，即可看到最近一次主回答的实际 token 消耗。</span>';
    }
    const total = Number(usage.totalTokens);
    if (!Number.isFinite(total)) {
        return '<span class="settings-muted">还没有可显示的用量读数。</span>';
    }
    const isEstimate = usage.source === 'estimate';
    const inT = _fmtTokenNumber(usage.promptTokens);
    const outT = _fmtTokenNumber(usage.completionTokens);
    const parts = [];
    parts.push(`输入 ${inT} + 输出 ${outT} ${isEstimate ? '≈' : '='} <strong>${_fmtTokenNumber(total)} tokens</strong>`);
    if (usage.attempts > 1) parts.push(`共 ${usage.attempts} 次调用（含重试）`);
    if (usage.partial) parts.push('部分尝试未返回 usage');
    if (isEstimate) parts.push('服务商未返回 usage，这是本地估算');
    const details = [];
    if (usage.cacheHitTokens != null) details.push(`缓存命中 ${_fmtTokenNumber(usage.cacheHitTokens)}`);
    if (usage.reasoningTokens != null) details.push(`思考 ${_fmtTokenNumber(usage.reasoningTokens)}`);
    if (usage.cacheMissTokens != null) details.push(`缓存未命中 ${_fmtTokenNumber(usage.cacheMissTokens)}`);
    const at = _fmtUsageTime(usage.at || usage.updatedAt);
    const title = details.length ? ` title="${escapeHtml(details.join(' · '))}"` : '';
    return `<span${title}><strong>最近一次回答：</strong>${parts.join(' · ')}${at ? ` <span class="settings-muted">（${at}）</span>` : ''}</span>`;
}

function _fmtMoneyAmount(currency, raw) {
    // 空串/缺字段不是 0：不能把“接口没给金额”显示成 ¥0.00（失败必须显示为查不到）。
    if (raw === null || raw === undefined || raw === '') return '';
    const n = Number(raw);
    if (!Number.isFinite(n)) return '';
    const c = String(currency || '').toUpperCase();
    if (c === 'CNY') return '¥' + n.toFixed(2);
    if (c === 'USD') return '$' + n.toFixed(2);
    return c ? `${c} ${n.toFixed(2)}` : n.toFixed(2);
}

/**
 * 余额接口回包 → 一行可读文字 + 状态。
 * 失败/不支持只显示原因，**绝不把失败显示成 ¥0**。
 * @returns {{state:'ok'|'low'|'error'|'muted', html:string}}
 */
function buildAiBalanceView(data) {
    if (!data || typeof data !== 'object') {
        return { state: 'error', html: 'DeepSeek 余额暂时查不到，点「刷新」重试。' };
    }
    if (data.supported === false) {
        return { state: 'muted', html: escapeHtml(data.message || '当前连接不支持查询余额（仅支持 DeepSeek 官方接口）。') };
    }
    if (data.ok !== true) {
        return { state: 'error', html: escapeHtml(data.message || 'DeepSeek 余额暂时查不到，点「刷新」重试。') };
    }
    const balances = Array.isArray(data.balances) ? data.balances : [];
    const lines = balances
        .map((b) => escapeHtml(_fmtMoneyAmount(b.currency, b.totalBalance)))
        .filter(Boolean);
    if (!lines.length) {
        return { state: 'error', html: '余额接口没有返回可用金额，点「刷新」重试。' };
    }
    // 低余额提示：仅按常见币种给保守阈值（CNY < 10 / USD < 2）；is_available=false 也提示。
    const low = data.isAvailable === false || balances.some((b) => {
        if (b.totalBalance === null || b.totalBalance === undefined || b.totalBalance === '') return false;
        const n = Number(b.totalBalance);
        const c = String(b.currency || '').toUpperCase();
        return Number.isFinite(n) && ((c === 'CNY' && n < 10) || (c === 'USD' && n < 2));
    });
    const at = _fmtUsageTime(data.fetchedAt);
    const tail = [
        data.cached ? '缓存' : '',
        at ? `${at} 更新` : ''
    ].filter(Boolean).join(' · ');
    const lowTag = low
        ? ' <span class="settings-balance-low">· 余额偏低，记得充值</span>'
        : '';
    const tailHtml = tail ? ` <span class="settings-muted">（${tail}）</span>` : '';
    const title = escapeHtml(`DeepSeek 官方余额接口 · 币种 ${balances.map((b) => b.currency || '—').join('/')}`);
    return {
        state: low ? 'low' : 'ok',
        html: `<span title="${title}"><strong>DeepSeek 余额：</strong>${lines.join(' / ')}${lowTag}${tailHtml}</span>`
    };
}

// ===== 设置面板 =====

export async function loadSettingsPanel() {
    const container = document.querySelector('#panel-settings .panel-body');
    if (!container) return;

    container.innerHTML = '<div class="panel-loading">加载设置中…</div>';

    try {
        // ★G2（TD-20261024-AICFG-G2）：与 settings.get 并行**真读** GET /user/settings/ai-config
        //   ——能力开关回填必须真读后端（2e 教训：不信本地缓存/不信别的口顺带）；
        //   settings.get 的 aiConfig 不含 capabilities 格（userSettings.js:42-54），故须单独打。
        //   失败不阻塞弹层：按「无字段=默认开」（!==false 口径）继续。
        // ★G3（TD-20261025-AICFG-G3 · 事3 / D6）：再并行**真读** GET /user/ai-config/presets
        //   ——弹层「AI 预设」下拉的数据源；失败/无预设 ⇒ **不渲染下拉**，不阻塞弹层其余。
        const [result, capRes, presetRes] = await Promise.all([
            settingsApi.get(),
            apiRequest('/user/settings/ai-config').catch((e) => {
                console.warn('[Panels] 能力开关回填失败（按默认开）:', e);
                return null;
            }),
            apiRequest('/user/ai-config/presets').catch((e) => {
                console.warn('[Panels] 预设列表读取失败（不渲染预设下拉）:', e);
                return null;
            })
        ]);
        const settings = result?.data || result || {};
        state.settings = settings;

        const prefs = settings.preferences || {};
        const ai = settings.aiConfig || {};
        // ★G3：下拉数据源（真读 GET presets）；读取失败时退回 state.aiPresets（不改 A-1/G5 既有显示口径的兜底）
        const presetRaw = presetRes && (presetRes.data || presetRes);
        const presetList = Array.isArray(presetRaw) ? presetRaw : [];
        const presetsForDisplay = presetList.length ? presetList : (state.aiPresets || []);
        // ★G3：无预设（或请求失败）⇒ 不渲染下拉——空下拉会把"没有预设"说成"未选择"，是骗人
        const showPresetSelect = Array.isArray(presetList) && presetList.length > 0;
        let defaultPreset = presetList.find((p) => p && p.isDefault) || null;
        // ★G2：与完整设置页 🧠 区**同键同源**——capabilities.movementNarrative.enabled，
        //   读法 !==false 即开（undefined=无字段=勾=默认开 / false=不勾 / true=勾）
        const capMovementEnabled = ((capRes && (capRes.data || capRes)) || {})
            .capabilities?.movementNarrative?.enabled !== false;
        // ★3f A-1（雷定音）：**删掉"模型/API URL"可编辑输入**。这里改成**只读一行**，
        //   且显示口径 = **后端 resolver 口径**（aiConfigResolver.js:227-362）：
        //   ★2026-10-25 G5 换位改判（TD-20261025-AICFG-G5 · 雷定音 K2「预设为准」）：
        //   ① 预设三级有 key ⇒ 预设（isDefault > 非内置 > 任意有 key；resolver 新序 ②）
        //   ② 没有可用预设 ⇒ 顶层 apiKey（resolver 新序 ③·**降为兜底不删**）
        //   ③ 都没有 ⇒ 未配置
        //   ★不再用 buildAISettings 的"选中预设优先"（那是前端显示口径，≠ resolver 实际口径）。
        const effective = buildEffectiveAiConnectionDisplay(ai, presetsForDisplay);
        const ctx = ai.context || {};
        const rawDialogue = ctx.rawDialogue || {};
        // ★2026-12-23 雷定音：默认 36 轮 / 450000 tokens（旧值只作兜底时也随默认更新）
        const tokenBudget = ctx.tokenBudget ?? 450000;
        const contextRounds = rawDialogue.rounds ?? 36;
        // ★2026-12-23 轻量版：最近一次主回答实际用量（先读内存态，再读本地展示缓存；不同存档不串）
        const _stateUsage = state.lastAiUsage && (!state.lastAiUsage.saveId || state.lastAiUsage.saveId === state.saveId)
            ? state.lastAiUsage
            : null;
        const lastUsage = _stateUsage || readLastAiUsage(state.saveId);
        const lastUsageHtml = buildLastAiUsageHtml(lastUsage);

        // ★G3（TD-20261025-AICFG-G3 · 事3）：预设下拉选项 = 预设名；选中项 = 当前 isDefault；
        //   无 isDefault ⇒ 显示「自动（数组首个）」（= resolver 新序 ②b/②c 的等效描述：数组顺序）
        const presetOptionsHtml = showPresetSelect
            ? `
                <label class="settings-field" title="切换后立即生效（后端 resolver 按 isDefault 选中该连接预设）">
                    <span class="stage-setting-label">当前 AI 连接:</span>
                    <select id="setting-ai-preset">
                        <option value="" ${defaultPreset ? 'disabled' : 'selected'}>自动（数组首个）</option>
                        ${presetList.map((p) => `<option value="${escapeHtml(p.id)}" ${(defaultPreset && p.id === defaultPreset.id) ? 'selected' : ''}>${escapeHtml(p.name || p.id || '未命名')}</option>`).join('')}
                    </select>
                </label>
            `
            : '';

        container.innerHTML = `
            <div class="settings-section" data-settings-group="connection">
                <h4>AI 配置</h4>
                <!-- ★3f C1：玩家可读提示（不露技术细节） -->
                <p class="settings-hint" id="setting-ai-hint">
                    这里可切换当前 AI 连接、调整上下文与偏好。<strong>要填写 Key、修改连接或新增连接预设</strong>，请点『前往完整设置』。
                </p>
                <!-- ★3f A-1：只读显示"实际生效连接"（与后端 resolver 同口径；不可编辑） -->
                <div class="settings-effective" id="setting-ai-effective" data-kind="${effective.kind}" data-health="${effective.health || 'ok'}"
                     title="${escapeHtml((effective.model || '—') + ' · ' + (effective.apiUrl || '默认地址'))}">
                    实际生效：${escapeHtml(effective.label)}
                </div>
                <!-- ★G3（TD-20261025-AICFG-G3 · 事3 / D6）：预设下拉（仅 GET 成功且有预设时渲染） -->
                ${presetOptionsHtml}
            </div>
            <div class="settings-section" data-settings-group="account-usage">
                <h4>账户与用量</h4>
                <div class="settings-usage-stack">
                <!-- ★2026-12-23 轻量版：DeepSeek 账户余额（只读、服务端代理、可刷新；失败绝不显示 0） -->
                    <div class="settings-status-card" id="setting-ai-balance-box">
                        <div class="settings-status-line">
                            <span id="setting-ai-balance">DeepSeek 余额：查询中…</span>
                            <button class="btn-secondary settings-refresh-button" type="button" id="setting-ai-balance-refresh">刷新</button>
                        </div>
                        <div class="stage-setting-desc">余额是账号里剩下的钱，不是下面的上下文预算；仅支持 DeepSeek 官方接口。</div>
                    </div>
                    <div>
                        <!-- ★2026-12-23 轻量版：最近一次主回答实际用量（不是 450000 预算；不含后台其它 AI 调用） -->
                        <div class="settings-status-card" id="setting-last-usage">${lastUsageHtml}</div>
                        <p class="settings-hint settings-usage-note">
                            只统计<strong>普通发送的主回答</strong>这一次模型调用（含重试）；手动封珠的收束轮暂不更新这一行；不含判官、感知、后台整理等其它调用。上下文里的 450000 是预算上限，不是这次实际花掉的量。
                        </p>
                    </div>
                </div>
            </div>
            <div class="settings-section" data-settings-group="context">
                <h4>上下文</h4>
                <p class="settings-hint">
                    默认已设为 <strong>36 轮 / 450000 tokens</strong>，通常不用改；下面用白话说明。
                </p>
                <div class="settings-context-fields">
                    <div class="stage-setting-row">
                        <label class="settings-field" title="AI 每次回答前会回看最近多少轮原始对话；一轮=你一句+角色一次回应。0=不回看。范围 0–50。">
                            <span class="stage-setting-label">对话轮数（回看多少轮）:</span>
                            <input class="settings-number-compact" type="number" id="setting-context-rounds" min="0" max="50" value="${contextRounds}" />
                        </label>
                    </div>
                    <div class="stage-setting-row">
                        <label class="settings-field" title="一次生成可用的上下文总容量（包含角色设定、记忆、世界书和对话原文），不是回复长度上限。范围 500–1,000,000。">
                            <span class="stage-setting-label">Token 预算（上下文总容量）:</span>
                            <!-- 450000/1000000 是六/七位数；旧默认输入框宽度只够 100000，数字会被裁掉最后一位。 -->
                            <input class="settings-number-budget" type="number" id="setting-token-budget" min="500" max="1000000" value="${tokenBudget}" />
                        </label>
                    </div>
                </div>
                <details class="settings-help">
                    <summary>轮数与 Token 说明</summary>
                    <div class="settings-help-body">
                        <p class="settings-hint">
                            每次回答前，AI 会回看最近多少轮对话原文（<strong>一轮 = 你说一句 + 角色回一次</strong>）。<br>
                            填 0 就不回看旧对话；轮数越多越连贯，也更慢、更费 token；最多 50 轮。
                        </p>
                        <p class="settings-hint">
                            Token 是 AI 计量文字的单位；这里指一次回答能带的<strong>全部上下文容量</strong>（角色设定、记忆、世界书、对话原文都算），<strong>不是回复字数上限</strong>。<br>
                            调大更不容易忘事，但更慢、更贵；调小更省钱，但可能记不住前文。范围 500–1,000,000。
                        </p>
                    </div>
                </details>
                <!-- DC-01 Phase 3: memory.depth / memory.coreDepth 已废弃，如需旧版完整设置请前往 settings.html -->
            </div>
            <div class="settings-section" data-settings-group="capabilities-preferences">
                <h4>能力与偏好</h4>
                <!-- ★G2（TD-20261024-AICFG-G2）：能力开关下沉 L1——与完整设置页 🧠 区同键同源
                     （capabilities.movementNarrative.enabled），读法 !==false 即开 -->
                <div class="settings-preference-list">
                    <div class="stage-setting-row">
                        <label class="settings-checkbox-field" title="关闭后移动正文退回模板（不再调用 AI 生成移动叙事）">
                            <span class="stage-setting-label">🚶 移动叙事 AI:</span>
                            <input type="checkbox" id="setting-cap-movement" ${capMovementEnabled ? 'checked' : ''} />
                        </label>
                        <div class="stage-setting-desc">关闭后移动正文退回模板。</div>
                    </div>
                    <div class="stage-setting-row">
                        <label class="stage-setting-label" for="setting-volume">音量:</label>
                        <div class="stage-slider-row">
                            <input type="range" id="setting-volume" value="${prefs.volume ?? 80}" />
                        </div>
                    </div>
                    <div class="stage-setting-row">
                        <!-- P1: 逐字显影速度档位 -->
                        <label class="settings-field">
                            <span class="stage-setting-label">对话逐字速度:</span>
                            <select id="setting-typewriter-speed">
                                ${Object.keys(TYPEWRITER_SPEEDS).map(k =>
                                    `<option value="${k}" ${state.typewriterSpeed === k ? 'selected' : ''}>${speedLabel(k)}</option>`
                                ).join('')}
                            </select>
                        </label>
                    </div>
                </div>
            </div>
            <div class="panel-actions">
                <button class="btn-primary" id="btn-save-settings">保存设置</button>
                <button class="btn-secondary" id="btn-open-settings-page">前往完整设置</button>
            </div>
        `;

        container.querySelector('#btn-save-settings').addEventListener('click', saveSettingsFromPanel);
        container.querySelector('#btn-open-settings-page').addEventListener('click', () => {
            // ★AICFG-UX B0（2026-12-22 雷定音）：`settings.html` 是书籍设置；
            //   用户专用设置页是 `user-settings.html`。此前指到 settings.html，拆分后那里早已没有
            //   AI 配置容器（真机/无头均验证 aiConfigContainer 不存在）。这里必须指回用户页。
            window.location.href = '/user-settings.html';
        });

        // ★2026-12-23 轻量版：余额查询不阻塞设置面板首屏（先渲染，再异步填这一行）。
        //   服务端已做 120s 缓存；这里只在打开设置/手动刷新/切换预设时请求。
        const loadAiBalance = async (forceRefresh = false) => {
            const balanceEl = container.querySelector('#setting-ai-balance');
            const refreshBtn = container.querySelector('#setting-ai-balance-refresh');
            if (!balanceEl) return;
            balanceEl.textContent = 'DeepSeek 余额：查询中…';
            balanceEl.dataset.state = 'loading';
            if (refreshBtn) refreshBtn.disabled = true;
            try {
                const res = await apiRequest('/user/settings/ai-config/balance' + (forceRefresh ? '?refresh=1' : ''));
                const view = buildAiBalanceView(res && res.data ? res.data : res);
                if (!document.body.contains(balanceEl)) return;
                balanceEl.innerHTML = view.html;
                balanceEl.dataset.state = view.state;
                balanceEl.title = '余额来自 DeepSeek 官方 /user/balance；只读，不扣费。';
            } catch (e) {
                if (document.body.contains(balanceEl)) {
                    balanceEl.textContent = 'DeepSeek 余额暂时查不到（网络/服务异常），点「刷新」重试。';
                    balanceEl.dataset.state = 'error';
                }
            } finally {
                if (refreshBtn && document.body.contains(refreshBtn)) refreshBtn.disabled = false;
            }
        };
        container.querySelector('#setting-ai-balance-refresh')?.addEventListener('click', () => loadAiBalance(true));
        loadAiBalance(false);

        // ★G3（TD-20261025-AICFG-G3 · 事3 / D6）：选中预设 ⇒ 调既有 POST /user/ai-config/presets
        //   带 setDefault:true（**不新造接口**；服务端唯一性重算 isDefault = 选中态唯一写口）。
        //   成功：①本地镜像唯一性 ②刷新「实际生效」显示（复用 G5 新序 buildEffectiveAiConnectionDisplay）
        //        ③toast「已切换预设：X（立即生效）」。
        //   失败：**不阻塞**其它格——只 toast 报错并把下拉回退到改动前的选中项（显示与实际永不背离）。
        const presetSelectEl = container.querySelector('#setting-ai-preset');
        if (presetSelectEl) {
            presetSelectEl.addEventListener('change', async () => {
                const pickedId = presetSelectEl.value;
                if (!pickedId) {
                    // 「自动（数组首个）」不是预设 ⇒ 无可落库的 isDefault 语义；
                    // 若已有当前预设，把下拉回退到它（显示必须与实际生效一致 = A-1「不骗人」）
                    if (defaultPreset) presetSelectEl.value = defaultPreset.id;
                    return;
                }
                const picked = presetList.find((p) => p && p.id === pickedId);
                if (!picked) return;
                const prevId = defaultPreset ? defaultPreset.id : '';
                presetSelectEl.disabled = true;
                try {
                    await apiRequest('/user/ai-config/presets', {
                        method: 'POST',
                        body: JSON.stringify({ preset: picked, setDefault: true })
                    });
                    // 本地镜像服务端唯一性（目标 true、其余 false），不重读接口
                    presetList.forEach((p) => { if (p) p.isDefault = (p.id === pickedId); });
                    defaultPreset = picked;
                    // ★AICFG-UX B0：buildAISettings() 在对话时读 state.aiPresets。
                    //   只改上面的 local presetList 不够——必须同步 state，否则「弹层显示已切、下一句仍走旧预设」。
                    state.aiPresets = presetList;
                    // 顺带维护旧 localStorage 缓存（不再作为决策源；只为旧模块/回退一致）。
                    if (typeof window.setAISelectedPreset === 'function') {
                        try { window.setAISelectedPreset(pickedId); } catch (e) {}
                    }
                    const effEl = document.getElementById('setting-ai-effective');
                    if (effEl) {
                        const eff = buildEffectiveAiConnectionDisplay(ai, presetList);
                        effEl.dataset.kind = eff.kind;
                        effEl.textContent = '实际生效：' + eff.label;
                    }
                    // 换预设可能换了账号/Key ⇒ 余额随生效连接重查（服务端按 key 指纹分区缓存）。
                    loadAiBalance(true);
                    showToast(`已切换预设：${picked.name || pickedId}（立即生效）`, 'success');
                } catch (e) {
                    console.warn('[Panels] 切换预设失败（不阻塞弹层其余）:', e);
                    presetSelectEl.value = prevId;
                    showToast('切换预设失败，实际生效未改变', 'error');
                } finally {
                    presetSelectEl.disabled = false;
                }
            });
        }
    } catch (error) {
        console.error('[Panels] 加载设置失败:', error);
        container.innerHTML = '<div class="panel-error">设置加载失败</div>';
    }
}

/**
 * ★3f A-1：只读"实际生效连接"——**与后端 resolver 同口径**（aiConfigResolver.js:227-362）。
 * ★2026-10-25 G5 换位改判（TD-20261025-AICFG-G5 · 雷定音 K2「预设为准」）：
 *   resolver 的口径已由「顶层优先」换成「预设为准、顶层降为兜底」⇒ 本函数**跟着换位**
 *   （否则弹层显示与实际生效相反 = 骗人，违 A-1 立下的"不骗人"承诺）：
 *   ① 预设三级有 key ⇒ 预设（isDefault > 非内置 > 任意有 key；resolver 新序 ②）
 *   ② 没有可用预设 ⇒ 顶层（resolver 新序 ③·**降为兜底不删**）
 *   ③ 都没有 ⇒ 未配置
 * ★不许用前端 buildAISettings 的"选中预设优先"（那是显示口径，≠ resolver 口径）。
 * @param {{apiKey?:string, model?:string, customModel?:string, apiUrl?:string}} aiConfig
 * @param {Array} presets
 * @returns {{kind:'preset'|'top'|'none', label:string, model:string, apiUrl:string, presetName?:string}}
 */
// ★AICFG-UX B0：把「实际生效」从内部字段 dump 改成用户能读的话。
//   不让主窗口首层出现 model=/url= 与长 URL 截断；原始值只放 title 供悬停诊断。
function _aiConnectionProviderName(apiUrl) {
    const u = String(apiUrl || '').toLowerCase();
    if (u.includes('deepseek')) return 'DeepSeek';
    if (u.includes('siliconflow')) return 'SiliconFlow';
    if (u.includes('openrouter')) return 'OpenRouter';
    if (u.includes('anthropic')) return 'Anthropic';
    if (u.includes('generativelanguage') || u.includes('googleapis')) return 'Google Gemini';
    if (u.includes('moonshot')) return 'Moonshot';
    if (u.includes('dashscope') || u.includes('aliyun')) return '阿里云';
    if (u.includes('openai.azure')) return 'Azure OpenAI';
    if (u.includes('openai')) return 'OpenAI';
    if (u.includes('localhost') || u.includes('127.0.0.1')) return '本地模型';
    return '自定义服务';
}

// 只对官方直连域做「一眼模型不匹配」提示；代理/聚合/本地不误报（模型名可能自定义）。
function _aiConnectionModelMismatch(apiUrl, model) {
    const u = String(apiUrl || '').toLowerCase();
    const m = String(model || '');
    if (!m) return false;
    if (u.includes('api.deepseek.com')) return !/deepseek/i.test(m);
    if (u.includes('api.anthropic.com')) return !/claude/i.test(m);
    if (u.includes('generativelanguage.googleapis.com')) return !/gemini/i.test(m);
    return false;
}

function buildEffectiveAiConnectionDisplay(aiConfig = {}, presets = []) {
    const ai = aiConfig || {};
    const list = Array.isArray(presets) ? presets : [];
    const keyOf = (p) => !!(p && p.apiKey);
    // ★G5 换位（2026-10-25）：① **预设三级先看**——isDefault > 非内置 > 任意有 key（= resolver 新序 ②）
    const pick = list.find((p) => p && p.isDefault && keyOf(p))
        || list.find((p) => p && !p.isBuiltin && keyOf(p))
        || list.find((p) => keyOf(p))
        || null;
    if (pick) {
        const model = pick.modelName || pick.model || '';
        const url = pick.apiUrl || '';
        const provider = _aiConnectionProviderName(url);
        const mismatch = _aiConnectionModelMismatch(url, model);
        return {
            kind: 'preset',
            presetName: pick.name || '',
            model,
            apiUrl: url,
            // 保留真实值给诊断；显示用「服务商 · 模型 · 预设名」，不把 URL 直接铺在脸上。
            health: mismatch ? 'warn' : 'ok',
            label: mismatch
                ? provider + ' · 模型「' + (model || '—') + '」与接口不匹配，请去完整设置检查'
                : provider + ' · ' + (model || '未指定模型') + (pick.name ? '（预设：' + pick.name + '）' : '')
        };
    }
    // ★G5 换位（2026-10-25）：② 没有可用预设 ⇒ **顶层兜底**（= resolver 新序 ③·降级但**不删**）
    if (ai.apiKey) {
        const model = ai.model || ai.customModel || '';
        const url = ai.apiUrl || '';
        const provider = _aiConnectionProviderName(url);
        const mismatch = _aiConnectionModelMismatch(url, model);
        return {
            kind: 'top',
            model,
            apiUrl: url,
            health: mismatch ? 'warn' : 'ok',
            label: mismatch
                ? provider + ' · 模型「' + (model || '—') + '」与接口不匹配，请去完整设置检查'
                : provider + ' · ' + (model || '未指定模型') + '（顶层配置）'
        };
    }
    // ③ 都没有
    return { kind: 'none', model: '', apiUrl: '', health: 'ok', label: '尚未配置 AI 连接（请前往完整设置）' };
}

function speedLabel(key) {
    const map = { slow: '慢', medium: '中', fast: '快', instant: '瞬间' };
    return map[key] || key;
}

async function saveSettingsFromPanel() {
    // ★3f A-1：本弹层**不再保存 model/apiUrl**（模型/接口由预设/顶层配置决定；
    //   避免第二写口把 resolver 顶层分支又"复活"成可编辑）。存 context + preferences。
    // ★G2（2026-10-24）：+ capabilities（能力开关下沉 L1，并入同一 saveAIConfig payload；
    //   后端 PUT userSettings.js:186 已直通，零后端改动）。
    const volume = parseInt(document.getElementById('setting-volume')?.value || '80', 10);
    const typewriterSpeed = document.getElementById('setting-typewriter-speed')?.value || 'medium';
    const contextRounds = parseInt(document.getElementById('setting-context-rounds')?.value || '36', 10);
    const tokenBudget = parseInt(document.getElementById('setting-token-budget')?.value || '450000', 10);
    // ★G2：能力开关读勾选（!==false 口径；元素缺失按默认开）
    const capMovementEnabled = document.getElementById('setting-cap-movement')?.checked !== false;

    // P1: 逐字速度即时生效，并持久化到 preferences
    setState({ typewriterSpeed });

    // DC-01 Phase 3: 上下文配置即时生效
    const context = {
        rawDialogue: { enabled: contextRounds > 0, rounds: Math.max(0, Math.min(50, contextRounds)) },
        tokenBudget: Math.max(500, Math.min(1000000, tokenBudget))
    };

    try {
        // ★G2：capabilities 并入既有 saveAIConfig payload（与 context 并存；PUT :186 局部更新直通）
        const capabilities = { movementNarrative: { enabled: capMovementEnabled } };
        const result = await settingsApi.saveAIConfig({ context, capabilities });
        const savedAiConfig = result?.data || {};

        // BUG-2026-0715-AI-CONFIG-401: 后端返回的 apiKey 可能是掩码 '***'
        // 不要把掩码写回 state，否则下一句对话会携带无效 key 导致 401
        if (savedAiConfig.apiKey === '***') {
            savedAiConfig.apiKey = state.aiSettings?.apiKey;
        }

        // 同步到 dialogue-service 使用的 aiSettings，使新上下文轮数立即生效
        // ★3f A-1：**只同步 context**（不把 model/apiUrl 写回 state，避免显示与实际漂移）
        setState({
            aiSettings: {
                ...(state.aiSettings || {}),
                context: savedAiConfig.context || context
            }
        });
        await settingsApi.savePreferences({ preferences: { volume, typewriterSpeed } });
        alert('设置已保存');
    } catch (error) {
        console.error('[Panels] 保存设置失败:', error);
        alert('保存失败');
    }
}
