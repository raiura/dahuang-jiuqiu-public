/**
 * 渲染调度器
 * 负责舞台、角色、对话框的渲染
 * 后续可由后端 VRC 命令驱动
 */

import { _mockDialogues_deprecated, PLACEHOLDER_AVATAR } from './config.js?v=91';
import { state, setState } from './state.js?v=91';
import { getCharacterCG } from './gallery-service.js?v=91';
import { scheduleApi } from './api.js?v=91';
import { computePositions } from './stage-layout.js?v=91';
import { StageManager } from './stage-manager.js?v=91';

const ELEMENT_CLASSES = {
    wood: 'element-wood',
    fire: 'element-fire',
    earth: 'element-earth',
    metal: 'element-metal',
    water: 'element-water'
};

/**
 * DEBT-23-P2-2: 对话文本区自动滚动到底部，确保长段尾部可见
 */
function scrollDialogueToBottom(element) {
    if (element) element.scrollTop = element.scrollHeight;
}

function getElementClass(element = '') {
    return ELEMENT_CLASSES[element.toLowerCase()] || 'element-default';
}

/**
 * 从 congenital.fiveElements 或 hexagram 名称推导五行 key
 */
function deriveElement(merged) {
    const fiveElements = merged.congenital?.fiveElements || merged.fiveElements;
    if (fiveElements) {
        const entries = Object.entries(fiveElements).filter(([, v]) => v > 0);
        if (entries.length > 0) {
            const maxKey = entries.reduce((a, b) => a[1] >= b[1] ? a : b)[0];
            return maxKey.toLowerCase();
        }
    }
    const hexagram = merged.congenital?.hexagram?.name || merged.hexagram || '';
    const trigramElementMap = {
        '乾': 'metal', '兑': 'metal',
        '震': 'wood', '巽': 'wood',
        '坎': 'water',
        '离': 'fire',
        '坤': 'earth', '艮': 'earth'
    };
    const first = hexagram.charAt(0);
    return trigramElementMap[first] || '';
}

function getAuraClass(yuanxiang = 0) {
    if (yuanxiang >= 0.7) return 'aura-friend';
    if (yuanxiang >= 0.3) return 'aura-neutral';
    return 'aura-hostile';
}

/**
 * 将后端角色数据适配为渲染所需格式
 */
function resolvePlaceholderAvatar(name) {
    if (!name || name === '无名') return PLACEHOLDER_AVATAR;
    return `/public/assets/characters/placeholder-${name}.png`;
}

function getCachedCharacter(char) {
    const id = char._id || char.id || char.characterId;
    if (id && state.characterCache instanceof Map && state.characterCache.has(id)) {
        return state.characterCache.get(id);
    }
    const name = char.characterName || char.name;
    if (name && state.characterCache instanceof Map) {
        for (const c of state.characterCache.values()) {
            if (c.name === name || c.characterName === name) return c;
        }
    }
    return null;
}

function normalizeCharacter(char) {
    // P1: 优先从持久 characterCache 补全完整角色数据（visual/五行/卦象），
    // 避免场景/心跳返回的极简列表覆盖高清 CG。
    const cachedChar = getCachedCharacter(char);
    const fullChar = cachedChar || state.characters?.find(c =>
        (c._id || c.id) === (char._id || char.id || char.characterId) ||
        c.name === (char.characterName || char.name)
    );
    const merged = { ...(fullChar || {}), ...char };

    const acquired = merged.acquired || merged._state?.acquiredHexagram;
    const hexagram = typeof acquired === 'object'
        ? (acquired.currentHexagram || acquired.name || merged.hexagram || fullChar?.hexagram || '未卜')
        : (merged.hexagram || acquired || fullChar?.hexagram || '未卜');
    const visual = merged.visual || {};
    const congenital = merged.congenital || fullChar?.congenital || {};
    const name = merged.name || merged.characterName || '无名';

    // Y-E3 消费端埋点（2026-08-25 雷定音：先埋点才能知道链路通不通）：
    // 角色卡渲染时记录 当前卦（实算回退）+ 爻辞显影层（manifestations）到达前端——
    // 浏览器 console 可见「[Y-E3] …」——验证「显影写入→API透出→前端渲染」链路；显示正式接线前先确认数据流
    try {
        const _mf = acquired?.manifestations || merged._state?.houtian?.manifestations || {};
        const _mfKeys = Object.keys(_mf);
        if (hexagram || _mfKeys.length) {
            console.log('[Y-E3] 角色卡渲染', name, '| 当前卦=' + hexagram, '| 显影爻位=[' + _mfKeys.join(',') + ']' + (_mfKeys.length ? ' 条数=' + _mfKeys.length : ''));
        }
    } catch (_) { /* 埋点静默 */ }

    const element = merged.element || merged._state?.element || fullChar?.element || deriveElement(merged) || '';

    // [BUGFIX] 重复 normalize 时不丢失高清情绪 CG；避免 settings 中的 .th.png 缩略图被当作舞台 CG
    const emotionCGs = visual.emotionCGs || merged.emotionCGs || {};
    const visualAvatar = visual.avatar || merged.avatar || merged.portrait || '';
    const emotionAvatar = emotionCGs.calm || emotionCGs[Object.keys(emotionCGs)[0]] || '';

    // 2026-07-09: 角色 ID 必须稳定。若后端数据缺少 _id/id/characterId，
    // 用 name 兜底生成稳定 ID，避免每次 renderCharacters 都产生新 ID 导致 StageManager 无法 diff。
    const stableId = merged._id || merged.id || merged.characterId || `char_${name.replace(/\s+/g, '_')}`;
    // DEBUG 2026-07-09
    if (!merged._id && !merged.id && !merged.characterId) {
        console.log('[Renderer] normalizeCharacter 生成稳定兜底 ID:', stableId, 'name:', name, 'raw:', char);
    }

    return {
        id: stableId,
        name,
        avatar: emotionAvatar || visualAvatar || resolvePlaceholderAvatar(name),
        cover: visual.cover || '',
        color: visual.color || '',
        emotionCGs,
        // AIVOICE · 角色声音配置(voice 字段·仅新增·不影响 CG/舞台形状——避免暴露 visual 给 stage-manager 读缩略图)
        voice: merged.visual?.voice || null,
        hexagram,
        trigrams: merged.trigrams || merged.trigramSymbols || fullChar?.trigrams || '',
        element,
        resonance: merged.resonance ?? merged._state?.resonance ?? merged.yuanxiang ?? fullChar?.resonance ?? 2,
        yuanxiang: merged.yuanxiang ?? merged.resonance ?? merged._state?.resonance ?? fullChar?.yuanxiang ?? 0.5,
        emotion: merged.emotion || merged._state?.emotion || merged.characterEmotion || '',
        // DESIGN-20260922-TOUCHMOOD 批1（锚 C）：VRC 动态情绪（八键）**单列透出**，供舞台心境徽记与表情 CG 同源消费。
        // ★不并入上一行的 `emotion`——该字段既有语义零改动；`main.js:217` 的 `c.emotion` 至今无上游（恒 ''）。
        vrcEmotion: state._vrcCharacterStates?.[stableId]?.emotion || '',
        // TD-20261231-CG-EMOTION-FE：VRC 情绪强度（后端既有 mood_intensity 0~1；缺失 null ⇒ 纹样按 0.5）
        vrcMoodIntensity: state._vrcCharacterStates?.[stableId]?.moodIntensity ?? null,
        // DESIGN-20260922-TOUCHMOOD §十六（甲案）：透出**六爻身体档案**（`congenital.sixYao`），
        // 供「触碰某一爻 → 读**她那一爻**的物证」——物证是她的身体史，缺则降级不编造（见 touch-points）。
        sixYao: merged.congenital?.sixYao || merged.core?.congenital?.sixYao || null,
        currentScene: merged.currentScene || merged._state?.currentScene || merged.state?.currentScene || '',
        currentActivity: merged.currentActivity || merged._state?.currentActivity || merged.activity || '',
        // 舞台布局可选字段
        weight: merged.weight,
        stageAnchor: merged.stageAnchor
    };
}

// ==================== StageManager 单例 ====================
let stageManager = null;

// VRC 情绪 CG 切换冷却：避免同一角色连续对话时频繁切换
const CG_SWITCH_COOLDOWN_MS = 1500;  // 生产环境下 1.5s，平衡防闪烁与实时性
const CG_MATCH_TIMEOUT_MS = 8000;    // 2026-07-30：match 请求超时——挂起不得毒化 pending（此前无超时，一次挂起该角色切换永久失效）
const CG_DOWNLOAD_WATCHDOG_MS = 20000; // 2026-07-30 picgo 云图库下载看门狗；2026-09-09 放宽到 20s（5MB 全尺寸 CG 在码率波动下常超 20s；TD-20261231-CG-EMOTION-FE 起注释/日志按本常量实算秒数）
const cgSwitchCooldowns = new Map();
const cgSwitchPending = new Map();   // characterId -> emotion，标记进行中的切换请求
const cgSwitchDesired = new Map();   // characterId -> emotion，queue-latest：冷却/进行中都记录最新期望，不丢切换
const cgDeferredTimers = new Map();  // characterId -> timerId，延迟补切去重
const cgPendingLoads = new Map();    // characterId -> token，最新一次预加载令牌（旧回调作废）

// AIVOICE · CG 表情切换侦察（双手：console + localStorage 持久日志·防回归）
const CG_JOURNAL_KEY = 'dhjq_cg_journal';
const CG_JOURNAL_MAX = 200;
function logCGEvent(type, data) {
    const entry = { ts: Date.now(), type, ...(data || {}) };
    console.log(`[CG-侦察][${type}]`, JSON.stringify(entry));
    try {
        const raw = localStorage.getItem(CG_JOURNAL_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        arr.push(entry);
        localStorage.setItem(CG_JOURNAL_KEY, JSON.stringify(arr.slice(-CG_JOURNAL_MAX)));
    } catch (e) { /* 埋点静默 */ }
}
// 导出/查看账本（浏览器 console 调 window.__dumpCGJournal()）
window.__dumpCGJournal = () => {
    try {
        const arr = JSON.parse(localStorage.getItem(CG_JOURNAL_KEY) || '[]');
        console.table(arr);
        return arr;
    } catch (e) { return []; }
};
window.__clearCGJournal = () => { try { localStorage.removeItem(CG_JOURNAL_KEY); } catch (e) {} };

function isCGSwitchInCooldown(characterId) {
    const until = cgSwitchCooldowns.get(characterId);
    return until && Date.now() < until;
}

function setCGSwitchCooldown(characterId) {
    cgSwitchCooldowns.set(characterId, Date.now() + CG_SWITCH_COOLDOWN_MS);
}

/**
 * 2026-07-30 CG 切换稳定性修复（picgo 云图库不稳，卡住后续不下载、表情切换失效）：
 * ① match 请求 8s 超时——挂起的请求不得把 cgSwitchPending 永久置位（此前一次挂起，
 *    该角色后续所有切换全部被「切换进行中」跳过，直到刷新页面）；
 * ② queue-latest——冷却/进行中产生的切换不再丢弃，记录最新期望情绪并延迟补切；
 * ③ 下载看门狗（TD-20261231-CG-EMOTION-FE 修正）——预加载 20s 未完成只记录告警、保持旧图继续等；
 *    **不再用 cache-buster 重设 img.src**（不触发整图从头重下），仍不行保持旧图等下轮。
 */
function withTimeout(promise, ms, fallback = null) {
    return Promise.race([
        promise,
        new Promise(resolve => setTimeout(() => resolve(fallback), ms))
    ]);
}

function scheduleDeferredSwitch(char) {
    if (cgDeferredTimers.has(char.id)) return;  // 已有补切计划，去重合并
    cgDeferredTimers.set(char.id, setTimeout(() => {
        cgDeferredTimers.delete(char.id);
        loadGalleryCGs([char]);
    }, CG_SWITCH_COOLDOWN_MS + 100));
}

function applyCGWithWatchdog(img, url, charId) {
    // TD-20261231-CG-EMOTION-FE（慢网修复 · 2026-12-31 用户定音）：
    // ① 预加载成功后再替换 img.src ⇒ 换图期间保留旧图（不空白、不闪占位）；
    // ② 预加载失败保留旧图（不回落 PLACEHOLDER）；
    // ③ 看门狗只观测（按实际常量 20s 写日志），**不再 cache-buster 重设 src** ⇒ 不从头重下；
    // ④ 令牌制：同一角色新一轮切换到来时，旧预加载回调作废（不覆盖新图）。
    const token = (cgPendingLoads.get(charId) || 0) + 1;
    cgPendingLoads.set(charId, token);
    const isCurrent = () => cgPendingLoads.get(charId) === token && img.isConnected;

    const preloader = new Image();
    let settled = false;
    preloader.onload = () => {
        settled = true;
        if (!isCurrent()) return;
        if (preloader.naturalWidth <= 0) return;   // 非有效图：保留旧图
        if (img.getAttribute('src') !== url) {      // 已有同图不重复赋值（避免无谓重加载）
            img.src = url;                          // 新图已就绪 ⇒ 此刻才替换
            logCGEvent('swap', { charId, url });
        }
    };
    preloader.onerror = () => {
        settled = true;
        if (!isCurrent()) return;
        console.warn('[Renderer] CG 预加载失败，保留旧图（不回落占位）:', charId, url);
        logCGEvent('preload-fail', { charId, url });
    };
    preloader.src = url;

    const watchdogSec = Math.round(CG_DOWNLOAD_WATCHDOG_MS / 1000);
    setTimeout(() => {
        if (!isCurrent() || settled) return;
        // 超过 20s 仍未完成：只告警、不重启下载（预加载继续自然等待，完成后再替换）
        console.warn(`[Renderer] CG 下载看门狗：${watchdogSec}s 未完成，保持旧图继续等待（不重启下载）:`, charId);
        logCGEvent('watchdog-pending', { charId, url, waitedMs: CG_DOWNLOAD_WATCHDOG_MS });
    }, CG_DOWNLOAD_WATCHDOG_MS);
    setTimeout(() => {
        if (!isCurrent() || settled) return;
        console.warn(`[Renderer] CG 下载看门狗：${watchdogSec * 2}s 仍未完成，保持旧图等待下次切换:`, charId);
        logCGEvent('watchdog-fail', { charId, url, waitedMs: CG_DOWNLOAD_WATCHDOG_MS * 2 });
    }, CG_DOWNLOAD_WATCHDOG_MS * 2);
}

function getStageManager() {
    if (!stageManager) {
        const layer = document.getElementById('character-layer');
        if (!layer) return null;
        stageManager = new StageManager(layer, {
            focusIntensity: 7,
            suppressAuraOnFocus: true,
            enableAnimations: true
        });
    }
    return stageManager;
}

/**
 * 清空舞台所有角色。
 * 用于 loadUserPreferences 等场景：在重新渲染前强制重置 StageManager，
 * 避免前一次 updateStage 的异步 enter 动画与本次渲染并发竞争导致 position 被覆盖。
 */
export function clearStage() {
    if (stageManager) {
        stageManager.clearAll();
    }
}

export function renderCharacters(characters = state.characters) {
    const layer = document.getElementById('character-layer');
    if (!layer) return;

    // FIX(QMZ-20260803-007): 按当前场景过滤角色，防止不在场角色误入舞台
    const currentSceneId = state.currentSceneId || state.save?.data?.worldState?.currentLocation;
    const visible = currentSceneId
        ? characters.filter(c => !c.currentScene || c.currentScene === currentSceneId)
        : characters;

    const normalized = visible.map(normalizeCharacter);
    setState({ characters: normalized });

    const manager = getStageManager();
    if (!manager) return;

    const stageSettings = state.stageSettings || {};
    // DEBUG 2026-07-09: 追踪舞台设置是否正确传入 renderer
    const stack = new Error().stack?.split('\n')?.slice(2, 4)?.join(' | ') || '';
    console.log('[Renderer] renderCharacters start time:', performance.now(), 'caller:', stack);
    console.log('[Renderer] renderCharacters stageSettings zoomFactor:', stageSettings.zoomFactor, 'type:', typeof stageSettings.zoomFactor, 'full:', JSON.stringify(stageSettings), 'normalized count:', normalized.length);
    const positions = computePositions(normalized, {
        layoutMode: stageSettings.layoutMode || 'auto',
        zoomFactor: stageSettings.zoomFactor ?? 1.0,
        distanceScaler: stageSettings.distanceScaler ?? 1.0,
        autoThreshold: stageSettings.autoThreshold || 5,
        autoSceneMood: stageSettings.autoSceneMood || 'none'
    });
    console.log('[Renderer] computePositions result sample:', positions[0], 'all positions:', JSON.stringify(positions));

    manager.updateStage(normalized, positions, {
        enableAnimations: stageSettings.animEnabled !== false,
        focusIntensity: stageSettings.focusIntensity ?? 7,
        suppressAuraOnFocus: stageSettings.suppressAuraOnFocus !== false,
        offsetX: stageSettings.offsetX ?? 0,
        offsetY: stageSettings.offsetY ?? 0
    });

    // 异步加载并替换 Gallery V2 CG
    loadGalleryCGs(normalized);

    // TD-PRESENCE-20260822 F1：在场人数变化（含心跳刷新/场景切换同路径）驱动提示条
    updatePresenceHint();
}

/**
 * TD-PRESENCE-20260822 F1（雷定音 C 方案·前端在场校验）：无人在场提示条。
 * state.characters 即当前场景在场角色（sceneApi.characters 同源，场景无人时舞台为空、不回退全量——
 * QMZ-20260811-001 已定）。空→显示「此处无人在场」；有人→隐。不堵输入，玩家可对天地独白。
 */
export function updatePresenceHint() {
    const hint = document.getElementById('presence-hint');
    if (!hint) return;
    const presentCount = Array.isArray(state.characters) ? state.characters.length : 0;
    hint.classList.toggle('hidden', presentCount > 0);
}

function isThumbnailUrl(url = '') {
    return /\.th\.(png|jpg|jpeg|webp)$/i.test(url) ||
           /\/th(\/|\.)/i.test(url) ||
           /thumbnail/i.test(url);
}

async function loadGalleryCGs(characters) {
    for (const char of characters) {
        // VRC 情绪优先：后端 VRC 层推导出的角色情绪比静态 char.emotion 更实时
        const vrcState = state._vrcCharacterStates?.[char.id];
        const effectiveEmotion = vrcState?.emotion || char.emotion;
        // TD-20261231-CG-EMOTION-FE：情绪纹按后端 mood_intensity 缩放（缺省 null ⇒ 模块内归一到 0.5）
        const moodIntensity = vrcState?.moodIntensity ?? char.vrcMoodIntensity ?? null;

        // ★2026-09-22 修复（雷实测：立绘表情变了、头顶徽记不变）：徽记原本只在**建槽**时渲染一次，
        //   此后 VRC 情绪变化只换 CG、徽记无人刷新 ⇒ 在此**紧接着**刷新徽记。
        //   ★★铁律：**必须早于**下面的 CG 冷却/占用判断（`continue`）——徽记廉价、**不吃 1.5s 冷却**；
        //     一旦挪到冷却之后，连续对话时徽记会被冷却冻住（就是本 bug 的形状）。锚：G9。
        getStageManager()?.updateMoodBadge?.(char.id, effectiveEmotion, moodIntensity);

        // queue-latest：无论是否被跳过，先记录最新期望情绪（不丢切换）
        cgSwitchDesired.set(char.id, effectiveEmotion);

        // 冷却检查：避免同一角色连续对话时频繁切换 CG——跳过但安排延迟补切
        if (isCGSwitchInCooldown(char.id)) {
            console.log('[Renderer] CG 冷却期内，记录期望并延迟补切:', char.id, 'emotion:', effectiveEmotion);
            logCGEvent('skip', { charId: char.id, reason: 'cooldown', emotion: effectiveEmotion });
            scheduleDeferredSwitch(char);
            continue;
        }

        // 避免并发请求竞争：如果同一角色已经有进行中的切换请求，跳过本次但安排补切
        const pendingEmotion = cgSwitchPending.get(char.id);
        if (pendingEmotion) {
            console.log('[Renderer] CG 切换进行中，记录期望并延迟补切:', char.id, 'pendingEmotion:', pendingEmotion, 'newEmotion:', effectiveEmotion);
            logCGEvent('skip', { charId: char.id, reason: 'pending', emotion: effectiveEmotion });
            scheduleDeferredSwitch(char);
            continue;
        }

        // 提前标记 pending 并设置冷却，防止 await 期间被后续 VRC 响应覆盖
        cgSwitchPending.set(char.id, effectiveEmotion);
        setCGSwitchCooldown(char.id);
        logCGEvent('switch-start', { charId: char.id, name: char.name, emotion: effectiveEmotion });

        const startTime = performance.now();
        try {
            // 优先使用本地高清情绪 CG，避免 API 无匹配时 fallback 到 settings 生成的 .th.png
            const localHd = resolveCharacterCG(char, effectiveEmotion);
            console.log('[Renderer] CG 切换开始:', char.id, 'name:', char.name, 'emotion:', effectiveEmotion, 'localHd:', localHd, 'time:', Math.round(startTime));

            // 2026-07-30：match 请求 8s 超时——挂起降级为本地 CG，不得毒化 pending
            const cgUrl = await withTimeout(getCharacterCG(char.id, { emotion: effectiveEmotion, currentCG: localHd }), CG_MATCH_TIMEOUT_MS, null);
            const finalUrl = cgUrl || localHd;
            const elapsed = Math.round(performance.now() - startTime);
            console.log('[Renderer] CG 请求完成:', char.id, 'emotion:', effectiveEmotion, 'elapsed:', elapsed + 'ms', 'cgUrl:', cgUrl, 'finalUrl:', finalUrl);
            logCGEvent('resolve', { charId: char.id, emotion: effectiveEmotion, cgUrl: cgUrl || '', finalUrl: finalUrl || '', elapsedMs: elapsed });

            if (!finalUrl) continue;

            const img = document.querySelector(`.char-avatar[data-character-id="${char.id}"]`);
            if (!img) {
                console.log('[Renderer] CG 找不到 img 元素:', char.id);
                logCGEvent('no-img', { charId: char.id, emotion: effectiveEmotion });
                continue;
            }

            // 禁止用低质量缩略图覆盖已有的高清 CG
            if (isThumbnailUrl(finalUrl) && !isThumbnailUrl(img.src)) {
                console.log('[Renderer] 跳过低质量缩略图覆盖高清 CG:', char.name, finalUrl);
                continue;
            }

            applyCGWithWatchdog(img, finalUrl, char.id);
            console.log('[Renderer] CG 已应用:', char.id, 'emotion:', effectiveEmotion, 'url:', finalUrl);
            logCGEvent('apply', { charId: char.id, emotion: effectiveEmotion, url: finalUrl });
        } finally {
            cgSwitchPending.delete(char.id);
            // queue-latest 补切：pending 期间产生了更新的期望情绪
            const desired = cgSwitchDesired.get(char.id);
            if (desired && desired !== effectiveEmotion) {
                scheduleDeferredSwitch(char);
            }
        }
    }
}

export function resolveCharacterCG(char, emotion = '') {
    if (!char) return null;
    if (char.emotionCGs) {
        const key = mapEmotionToKey(emotion);
        const cg = char.emotionCGs[key] || char.emotionCGs.calm;
        if (cg) return cg;
    }
    return char.avatar || char.portrait || null;
}

/**
 * P1-2: 卦象角标 tooltip 爻辞占位
 * TODO: 后续可接入后端 / 世界书提供的完整爻辞数据
 */
function getHexTooltipYao(hexagramName = '') {
    const snippets = {
        '雷天大壮': '大壮，利贞。',
        '水雷屯': '屯，元亨利贞，勿用有攸往。',
        '乾': '乾，元亨利贞。',
        '坤': '坤，元亨，利牝马之贞。',
        '坎': '坎，有孚维心，亨。',
        '离': '离，利贞，亨。',
        '震': '震，亨。',
        '巽': '巽，小亨。',
        '艮': '艮其背，不获其身。',
        '兑': '兑，亨，利贞。'
    };
    return snippets[hexagramName] || '卦象流转，天机未泄。';
}

/**
 * P1-2: 触发所有角色卦象角标的爻变闪烁动画
 * 在场景切换或天象变化时调用
 */
export function triggerYaoChangeBlink() {
    document.querySelectorAll('.hex-badge').forEach(badge => {
        badge.classList.remove('yao-changed');
        // 强制重排以允许动画重新触发
        void badge.offsetWidth;
        badge.classList.add('yao-changed');
        setTimeout(() => badge.classList.remove('yao-changed'), 1000);
    });
}

function mapEmotionToKey(emotion = '') {
    const map = {
        '平静': 'calm', 'calm': 'calm',
        '开心': 'happy', '高兴': 'happy', '快乐': 'happy', 'happy': 'happy',
        '生气': 'angry', '愤怒': 'angry', 'angry': 'angry',
        '悲伤': 'sad', '难过': 'sad', '伤心': 'sad', 'sad': 'sad',
        '惊讶': 'surprise', '惊奇': 'surprise', 'surprise': 'surprise',
        '受伤': 'hurt', '痛苦': 'hurt', 'hurt': 'hurt',
        '害羞': 'shy', '羞涩': 'shy', 'shy': 'shy',
        '严肃': 'serious', '凝重': 'serious', '认真': 'serious', 'serious': 'serious'
    };
    return map[emotion.trim()] || 'calm';
}

/**
 * 根据当前说话角色更新舞台高亮/隐藏
 * 不在场的角色透明度降低，当前说话角色恢复高亮
 *
 * P1 群像锚定：支持传入 characterId，避免同名或 VRC segment 直接提供 ID 时二次查找。
 * @param {string} speakerName - 发言人名称（用于日志/兜底）
 * @param {string|null} characterId - 可选，角色 ID，优先使用
 */
export function updateStageFocus(speakerName, characterId = null) {
    const manager = getStageManager();
    if (!manager) return;

    const stageSettings = state.stageSettings || {};
    if (!stageSettings.focusEnabled) {
        manager.clearFocus();
        return;
    }

    if (!speakerName && !characterId) {
        manager.clearFocus();
        return;
    }

    let char = null;
    if (characterId) {
        char = state.characters.find(c =>
            (c._id || c.id || c.characterId) === characterId
        );
    }
    if (!char && speakerName) {
        char = state.characters.find(c => c.name === speakerName);
    }
    if (!char) {
        manager.clearFocus();
        return;
    }

    manager.focus(char.id);
}

/**
 * SCENE-OPENING-2026-0723: 渲染动态场景入场旁白。
 * 替代旧的 mockDialogues 硬编码，从场景/角色/日程数据动态拼接。
 *
 * @param {Object} scene - 当前场景对象 { name, description, hourlyAtmosphere }
 * @param {string} openingMessage - 世界级开场白（Game.config.openingMessage）
 * @param {Array} characterSchedules - 在场角色日程 [{ characterName, activity, location }]
 */
export function renderOpeningNarration(scene = null, openingMessage = '', characterSchedules = []) {
    const textEl = document.getElementById('dialogue-text');
    const speakerEl = document.querySelector('.speaker-name');
    const emotionEl = document.getElementById('dialogue-emotion');
    const dots = document.querySelectorAll('#dialogue-layer .resonance-dot');

    if (speakerEl) speakerEl.textContent = '旁白';
    if (emotionEl) emotionEl.textContent = '';
    dots.forEach(dot => dot.classList.remove('active'));

    // 拼接入场旁白
    let narration = '';

    // NOTE-2026-0724-V1-DEPRECATION: Game.config.openingMessage 是世界层 V1 开场白，
    // SCENE-OPENING-2026-0723 后改由场景数据 + 角色日程动态生成，不再渲染旧文本。
    // 参数保留以避免破坏调用方；场景存在时完全忽略 openingMessage。
    const hasScene = scene && (scene.name || scene.sceneName || scene.hourlyAtmosphere || scene.description);

    // 1. 场景名称 + 氛围
    if (scene) {
        const sceneName = scene.name || scene.sceneName || '';
        // HJVP2.3 Z2（B 类 #5 基调位定音存照·取值零改）：入场旁白=地利独值（hourlyAtmosphere.default），
        // 勿以旁白判定合成制——语义归属见 TD-HJVP23；若雷翻判旁白亦吃合成值，属另批改判，仅改此一行取值位。
        const atmosphere = scene.hourlyAtmosphere?.default || '';
        if (sceneName || atmosphere) {
            narration += '<p>';
            if (sceneName) narration += `<strong>${escapeHtml(sceneName)}</strong>`;
            if (sceneName && atmosphere) narration += '。';
            if (atmosphere) narration += escapeHtml(atmosphere);
            narration += '</p>';
        }
        // 场景描述
        if (scene.description && scene.description.trim()) {
            narration += `<p>${escapeHtml(scene.description.trim())}</p>`;
        }
    }

    // 3. 在场角色概览
    if (characterSchedules && characterSchedules.length > 0) {
        narration += '<p style="font-size:0.9em;opacity:0.85;">';
        const lines = characterSchedules.map(s => {
            const charId = s.characterId || s.id || s._id;
            // FIX-2026-0724: schedule 数据可能缺失 characterName，需从 characterCache / state.characters 回填
            const cachedChar = charId && state.characterCache instanceof Map
                ? state.characterCache.get(charId)
                : null;
            const stateChar = charId
                ? state.characters.find(c => (c._id || c.id || c.characterId) === charId)
                : null;
            const name = s.characterName || s.name
                || cachedChar?.name || cachedChar?.characterName
                || stateChar?.name || stateChar?.characterName
                || '某人';
            const activity = s.activity || '';
            const location = formatScheduleLocation(
                s,
                state.currentSceneId || state.save?.data?.worldState?.currentLocation || '',
                state.currentScene?.name || state.currentScene?.sceneName || ''
            );
            if (activity) {
                return `${escapeHtml(name)}正在${location ? escapeHtml(location) + ' ' : ''}${escapeHtml(activity)}`;
            }
            return `${escapeHtml(name)}在此处`;
        });
        narration += lines.join('；') + '。';
        narration += '</p>';
    }

    // 4. 兜底：V1 的 openingMessage 已废弃，不再渲染；
    //    若动态内容全部缺失，使用通用中性旁白。
    if (!narration.trim()) {
        narration = '<p>你踏入了这个世界。</p>';
    }

    if (textEl) {
        textEl.innerHTML = narration;
        scrollDialogueToBottom(textEl);
    }
}

function formatScheduleLocation(schedule, currentSceneId, currentSceneName) {
    if (schedule.locationName) return schedule.locationName;
    if (schedule.location && schedule.location === currentSceneId) return currentSceneName || '';
    return '';
}

/**
 * FIX-2026-0802（场景切换旁白不更新）：统一的入场旁白刷新入口。
 *
 * 修复前两个 bug：
 * ① renderOpeningNarration 只在初次 load 调用一次——切换场景后旁白停留在初始场景；
 * ② 在场角色概览用全部日程角色且不过滤场景——任何场景都显示「林婉/陆苍雪/…在此处」。
 *
 * 现在：初次 load 与 moveToScene 后都调用本函数；角色概览按当前场景过滤
 * （schedule.location === 当前场景）。无在场角色时不输出概览行。
 */
export async function refreshOpeningNarration() {
    let scheduleData = [];
    try {
        if (state.gameId && state.characters && state.characters.length > 0) {
            const charIds = state.characters.map(c => c._id || c.id || c.characterId).filter(Boolean);
            const hour = state.save?.data?.worldState?.gameTime?.hour ?? 0;
            if (charIds.length > 0) {
                const result = await scheduleApi.batchQuery({
                    gameId: state.gameId,
                    saveId: state.saveId,
                    characterIds: charIds,
                    hour
                });
                const entries = result?.data || result || [];
                const currentSceneId = state.currentSceneId || state.save?.data?.worldState?.currentLocation || '';
                // 按当前场景过滤在场角色（location 为空的老数据保留显示，避免误伤）
                scheduleData = entries.filter(s => !s.location || s.location === currentSceneId);
            }
        }
    } catch (e) {
        console.warn('[Renderer] 日程批量查询失败，使用无日程旁白:', e.message);
    }

    renderOpeningNarration(state.currentScene || null, '', scheduleData);
}

function escapeHtml(text) {
    if (!text) return '';
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

/**
 * 渲染对话文本。优先使用传入的 data，无 data 时回退到 deprecated mock。
 * @param {Object|null} data - { speaker, emotion, resonance, avatar, text }
 * @param {number} index - mockDialogues 兜底索引（仅无 data 时使用）
 */
export function renderDialogue(data = null, index = state.dialogueIndex) {
    if (!data) {
        // 终极兜底：无后端数据时
        data = _mockDialogues_deprecated[index];
    }
    if (!data) return;

    const speakerEl = document.querySelector('.speaker-name');
    const emotionEl = document.getElementById('dialogue-emotion');
    const textEl = document.getElementById('dialogue-text');
    const avatarEl = document.getElementById('speaker-avatar-img');
    const dots = document.querySelectorAll('#dialogue-layer .resonance-dot');

    if (speakerEl) speakerEl.textContent = data.speaker;
    if (emotionEl) emotionEl.textContent = '情绪：' + (data.emotion || '');
    if (textEl) {
        textEl.innerHTML = data.text;
        scrollDialogueToBottom(textEl);
    }
    if (avatarEl) {
        avatarEl.src = data.avatar || PLACEHOLDER_AVATAR;
        avatarEl.alt = data.speaker;
    }

    dots.forEach((dot, i) => {
        dot.classList.toggle('active', i < (data.resonance || 0));
    });

    updateStageFocus(data.speaker);
}

/**
 * 后续扩展接口：由外部调用以重新渲染整个场景
 */
export function renderScene(characters, dialogue) {
    if (characters) renderCharacters(characters);
    if (dialogue !== undefined) {
        state.dialogueIndex = dialogue;
        renderDialogue();
    }
}
