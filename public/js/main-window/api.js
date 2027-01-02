/**
 * 后端 API 封装
 * 统一 fetch、token 注入、错误处理
 */

import { getToken, getUserId } from './auth-helpers.js?v=91';

const API_BASE = '/api';

/**
 * 统一请求封装
 *
 * ★★MANUALCLOSE T-7（令 TD-20261214-MANUALCLOSE §二之补2）：新增**可选** `options.timeoutMs`
 *   —— 超时（AbortController）**只在显式传入时生效**（缺省 0/未传 ⇒ 与旧行为逐字相同：裸 fetch 无超时）。
 *   为什么只做手动封珠这一条：手动 `/close` 现在是「最多 3 次 × 30s + 退避」的长请求（可达 ~92s），
 *   旧前端"无限等"会挂死；抬到 120s 覆盖它。其余请求**不传** ⇒ 零行为变化。
 *   超时错误形状：`error.code='request_timeout'`、`error.timeoutMs`（供上层给"人话"提示）。
 */
export async function apiRequest(path, options = {}) {
    // ★T-7：`timeoutMs` 是本层参数，**不能**漏进 fetch options（未声明参数会被 fetch 忽略但语义脏）
    const { timeoutMs = 0, ...fetchOptions } = options || {};
    const token = getToken();
    const headers = {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'Content-Type': 'application/json',
        ...(fetchOptions.headers || {})
    };

    const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
    const limit = Number(timeoutMs) > 0 ? Number(timeoutMs) : 0;
    const controller = (limit > 0 && typeof AbortController !== 'undefined') ? new AbortController() : null;
    let timer = null;
    if (controller) {
        timer = setTimeout(() => { try { controller.abort(); } catch (_) { /* 静默 */ } }, limit);
    }
    let res;
    try {
        res = await fetch(url, {
            ...fetchOptions,
            headers,
            ...(controller ? { signal: controller.signal } : {})
        });
    } catch (e) {
        if (e && (e.name === 'AbortError' || e.code === 'ABORT_ERR')) {
            const timeoutErr = new Error(`请求超时（${Math.round(limit / 1000)}s）`);
            timeoutErr.code = 'request_timeout';
            timeoutErr.timeoutMs = limit;
            throw timeoutErr;
        }
        throw e;
    } finally {
        if (timer) clearTimeout(timer);
    }

    if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        const error = new Error(err.message || `API ${res.status}: ${res.statusText}`);
        // ★TD-20261019-MOVEFLOW-NARRATIVE 乙-3：把 HTTP 状态与后端错误码**挂到 error 上**（纯附加）
        //
        //   做了什么：`error.status` / `error.code` / `error.errors`（后端形状 `{errors:{code,condensed}}`）。
        //   为什么：移动交互通道必须按 409 的**四种 code** 分流（凝缩回落 / 封顶抵达 / 并发冲突 /
        //     珠已封），而这里原来只抛一句 message ⇒ 前端只能拿中文文案做字符串匹配，
        //     后端一改措辞前端就全断（本仓判例：不要用展示文案当契约）。
        //   为什么这么选（放弃了什么）：在**唯一**的请求封装里挂一次，所有调用方零改动、
        //     message 语义不变（旧代码只读 `.message` 的继续照旧）；放弃"给 movementApi 另写一份
        //     fetch" —— 那会把 token 注入/204/错误解析复制成第二份实现（判例「单一入口」）。
        error.status = res.status;
        // ★TD-20261212-DIALOGSEAL-P2B：409 `seal_pending` 的形状是**顶层** `{code, sealing:{startedAt,beadEntryId}}`
        //   （不是本仓移动链的 `errors:{code}`）⇒ 顶层 `err.code` 一并兜底；`sealing` 纯附加透传，
        //   供 dialogue-service 的 sealing 等待态还原起点（不进 message、不影响旧调用方）。
        error.code = (err.errors && err.errors.code) || err.code || null;
        error.errors = err.errors || null;
        // 移动入口（/user/saves/:id/move）的 409 走既有 `errors:{code,sealing}` 结构 ⇒ 两种层级都兜底
        error.sealing = err.sealing || (err.errors && err.errors.sealing) || null;
        throw error;
    }

    // 204 No Content
    if (res.status === 204) return null;

    return res.json();
}

// ===== 认证 =====
export const authApi = {
    login: (username, password) =>
        apiRequest('/auth/login', {
            method: 'POST',
            body: JSON.stringify({ username, password })
        })
};

// ===== 游戏 =====
export const gameApi = {
    resolveId: (key) =>
        apiRequest(`/games/resolve-id?key=${encodeURIComponent(key)}`),

    getBySlug: (slug) =>
        apiRequest(`/games/${encodeURIComponent(slug)}`),

    update: (id, data) =>
        apiRequest(`/games/${encodeURIComponent(id)}`, {
            method: 'PUT',
            body: JSON.stringify(data)
        })
};

// ===== 存档 =====
export const saveApi = {
    list: (params = {}) => {
        const qs = new URLSearchParams(params).toString();
        return apiRequest(`/user/saves${qs ? '?' + qs : ''}`);
    },

    get: (id) => apiRequest(`/user/saves/${encodeURIComponent(id)}`),

    // ★2026-12-20（长距 /move 黑屏修复）：世界落定态的轻读口（含 worldSettling/settlementPhase…）。
    worldState: (id) => apiRequest(`/user/saves/${encodeURIComponent(id)}/world-state`),

    // ★D7c（Y-6 体质格·只读展示）：档级角色体质读侧（objectIds + 渲染文本）
    constitution: (saveId, characterId) =>
        apiRequest(`/user/saves/${encodeURIComponent(saveId)}/characters/${encodeURIComponent(characterId)}/constitution`),

    update: (id, data) =>
        apiRequest(`/user/saves/${encodeURIComponent(id)}`, {
            method: 'PUT',
            body: JSON.stringify(data)
        }),

    create: (data) =>
        apiRequest('/user/saves', {
            method: 'POST',
            body: JSON.stringify(data)
        }),

    delete: (id) =>
        // ★TD-20261111-CHARACTERCARD-CLEANUP（雷 2026-11-11「#21 修」）：硬删口要求 ?confirm=true，
        //   旧实现漏了该参数 ⇒ 服务端 400、5 秒撤销后的「彻底删除」从未执行（回收站滞留 17 档）。
        apiRequest(`/user/saves/${encodeURIComponent(id)}?confirm=true`, {
            method: 'DELETE'
        }),

    softDelete: (id) =>
        apiRequest(`/user/saves/${encodeURIComponent(id)}?soft=true`, {
            method: 'DELETE'
        }),

    restore: (id) =>
        apiRequest(`/user/saves/${encodeURIComponent(id)}/restore`, {
            method: 'POST'
        }),

    duplicate: (id) =>
        apiRequest(`/user/saves/${encodeURIComponent(id)}/duplicate`, {
            method: 'POST'
        }),

    move: (id, targetSceneId) =>
        apiRequest(`/user/saves/${encodeURIComponent(id)}/move`, {
            method: 'POST',
            body: JSON.stringify({ targetSceneId }),
            // ★2026-12-20：move 不再无限等——即便后端将来又阻塞，最多 120s 也把遮罩还给玩家（超时后给提示）。
            timeoutMs: 120000
        }),

    advanceTime: (id, advanceHours) =>
        apiRequest(`/user/saves/${encodeURIComponent(id)}/time`, {
            method: 'PUT',
            body: JSON.stringify({ advanceHours })
        })
};

// ===== 角色（NPC / 世界角色）=====
export const characterApi = {
    list: ({ gameId, saveId, sceneId }) => {
        const params = { gameId };
        if (saveId) params.saveId = saveId;
        if (sceneId) params.sceneId = sceneId;
        const qs = new URLSearchParams(params).toString();
        return apiRequest(`/characters?${qs}`);
    },

    get: (id, { saveId } = {}) => {
        const qs = saveId ? `?saveId=${encodeURIComponent(saveId)}` : '';
        return apiRequest(`/characters/${encodeURIComponent(id)}${qs}`);
    }
};

// ===== 用户角色（玩家自定义角色）=====
// NOTE: world-entrance 需要同时展示 NPC 和玩家自定义角色
// UserCharacter 与 Character 数据结构不同，前端需统一格式化
export const userCharacterApi = {
    list: () =>
        apiRequest('/user-characters')
};

/**
 * ★★B3（TD-20261214-B3-CLOSELEAVE · 令 B-4）：`/close` 请求体构造（纯函数·可单测）。
 *   `syntheticMessage` = 玩家所选/自定义的结束/邀约动作句；**缺省/空 ⇒ 不出现该键**（后端回落默认，B-3）。
 *   其余键逐字保持既有形状（旧客户端/旧调用零影响）。
 */
export function buildCloseDialogueBody({
    gameId, saveId, closeReason = 'natural', pendingDestination = null, monologues = [],
    playerInvite = null, manualSealRound = false, sealRoundContext = null,
    requestId = null, syntheticMessage = null, closingFreeText = null
} = {}) {
    return {
        gameId,
        saveId,
        closeReason,
        pendingDestination,
        monologues,
        ...(playerInvite ? { playerInvite } : {}),
        ...(manualSealRound === true ? { manualSealRound: true } : {}),
        ...(manualSealRound === true && requestId ? { requestId } : {}),
        ...(manualSealRound === true && sealRoundContext ? {
            mode: sealRoundContext.mode || 'scene',
            characterId: sealRoundContext.characterId || undefined,
            useScriptwriterMode: sealRoundContext.useScriptwriterMode === true
        } : {}),
        // ★TD-20270102-CLOSING-FREE-INPUT：现场自由结束输入（非空优先于预设模板句；缺省时旧 syntheticMessage 逻辑逐字不变）
        ...(typeof closingFreeText === 'string' && closingFreeText.trim()
            ? { closingFreeText: closingFreeText.trim() }
            : (typeof syntheticMessage === 'string' && syntheticMessage.trim() ? { syntheticMessage: syntheticMessage.trim() } : {}))
    };
}

// ===== 对话 =====
export const dialogueApi = {
    generate: ({ message, gameId, saveId, characterId, mode, useScriptwriterMode, aiSettings, history, contextRounds, clientMessageId }) =>
        apiRequest('/dialogue', {
            method: 'POST',
            body: JSON.stringify({ message, gameId, saveId, characterId, mode, useScriptwriterMode, aiSettings, history, contextRounds, clientMessageId })
        }),

    // P1-CB：显式关闭当前对话辰珠（封珠），推进 1 辰
    // P2-CB：支持传入 closeReason / pendingDestination / monologues
    // ★V-14 P5 W-6（TD-20261213-V14-P5）：可选 `playerInvite:{characterId, sceneId|null, toSceneName?}`
    //   —— 只加一个可选键；**缺省不传** ⇒ 请求体与旧形状逐字相同（旧后端/旧路径零影响）。
    // ★★MANUALCLOSE（TD-20261214-MANUALCLOSE · 令 §一 W-1 / §二之补2 T-6/T-7）：手动封珠 = 玩家起身的一轮收束：
    //   `manualSealRound:true` + 收束轮的**同链上下文**（mode/characterId/useScriptwriterMode，与
    //   `/api/dialogue` 同源）+ **`requestId`**（T-6 幂等键）+ **`timeoutMs`**（T-7：手动这条 120s）。
    //   **缺省（false/null）⇒ 请求体逐字旧形状**（不带任何新键、不传 timeout ⇒ 裸 fetch 旧行为）。
    // ★★B3（令 B-4）：新增可选 `syntheticMessage`（玩家所选/自定义的结束/邀约动作句）；
    //   缺省 ⇒ 请求体不出现该键（旧形状逐字）；构造收敛到 `buildCloseDialogueBody`（与体形状同源）。
    closeDialogue: ({ timeoutMs = 0, ...closeOptions } = {}) =>
        apiRequest('/dialogue/close', {
            method: 'POST',
            // ★T-7：超时只在显式传入时生效（手动封珠传 120s；其余调用方不传 ⇒ 旧行为）
            ...(Number(timeoutMs) > 0 ? { timeoutMs: Number(timeoutMs) } : {}),
            body: JSON.stringify(buildCloseDialogueBody(closeOptions))
        }),

    // ★TD-20270102-CLOSING-FREE-INPUT：自由结束输入的目的地只读预检（零写库、零推辰、不调 AI）
    resolveClosingDestination: ({ gameId, saveId, freeText, currentSceneId }) =>
        apiRequest('/dialogue/resolve-closing-destination', {
            method: 'POST',
            body: JSON.stringify({ gameId, saveId, freeText, currentSceneId })
        }),

    getHistory: (saveId, { gameId, limit = 50, offset = 0, date } = {}) => {
        const params = { saveId, limit, offset };
        if (gameId) params.gameId = gameId;
        if (date) params.date = date;
        const qs = new URLSearchParams(params).toString();
        return apiRequest(`/dialogue/history?${qs}`);
    },

    getHistoryDates: (saveId, { gameId } = {}) => {
        const params = { saveId };
        if (gameId) params.gameId = gameId;
        const qs = new URLSearchParams(params).toString();
        return apiRequest(`/dialogue/history/dates?${qs}`);
    },

    // ★★DLGLOCK L-6（TD-20261214-DLGLOCK §一 · 逃生①）：当前 open 对话珠**读口**（F5/重进恢复用）。
    //   后端 `GET /api/dialogue/active`：有 ⇒ { active:true, entryId, phase, roundCount, maxRounds,
    //   participants, lastSegments }；无 ⇒ { active:false }（读口 fail-open，不 500）。
    //   为什么单列：这是"刷新后恢复对话层与结束按钮"的唯一取数口（此前 0 个 open 读口 ⇒ 锁了会软锁）。
    active: (saveId, { gameId } = {}) => {
        const params = { saveId };
        if (gameId) params.gameId = gameId;
        const qs = new URLSearchParams(params).toString();
        return apiRequest(`/dialogue/active?${qs}`);
    }
};

// AIVOICE · 语音合成（TTS 代理，key 服务端持有）
export const voiceApi = {
    tts: ({ text, provider, voiceId, voiceDesign, emotion, format = 'mp3' }) =>
        apiRequest('/voice/tts', {
            method: 'POST',
            body: JSON.stringify({ text, provider, voiceId, voiceDesign, emotion, format })
        })
};

// ===== 移动辰珠（玩家移动辰珠「同行」·TD-20260915-MOVEMENT-UI / 批三 MOVEMENT-TRUST）=====
// 玩家主动 /invite：邀请 NPC 同行（NPC 判定在后端·前端只呈现选项与结果）
// NPC 主动 /respond：玩家回应 follow/stay/custom
//   ★S2-3：respond 的对话珠标识**可选**——缺省由后端自解析（前端不掌握内部珠子拓扑·非全知）
//   ★S1（批三）：`clientRequestId` = **每次用户动作一个**的请求幂等键（后端 `{saveId,clientRequestId}`
//     sparse unique）；网络重试**沿用同一个** ⇒ 后端只落一颗珠（响应 `deduped:true` + 同 entryId）。
export const movementApi = {
    invite: ({ saveId, characterId, destination, customText, clientRequestId }) =>
        apiRequest('/movement/invite', {
            method: 'POST',
            body: JSON.stringify({
                saveId,
                characterId,
                destination,
                ...(customText ? { customText } : {}),
                ...(clientRequestId ? { clientRequestId } : {})
            })
        }),

    respond: ({ saveId, choice, customText, dialogueBeadId, clientRequestId, interactive }) =>
        apiRequest('/movement/respond', {
            method: 'POST',
            body: JSON.stringify({
                saveId,
                choice,
                ...(customText ? { customText } : {}),
                // 可选透传：只在调用方**确实持有**该标识时才带上（本批前端一律不传）
                ...(dialogueBeadId ? { dialogueBeadId } : {}),
                ...(clientRequestId ? { clientRequestId } : {}),
                // ★T-14（雷定音「直接沿用玩家邀请」）：follow 进交互层；不传 ⇒ 旧一次生成路径逐字不变
                ...(interactive === true ? { interactive: true } : {})
            })
        }),

    // ★★TD-20261019-MOVEFLOW-NARRATIVE 乙-3（雷 2026-10-19 定音 §二十）：
    //   **交互通道** = 开放珠（一息）+ 逐息推进（`/open` → `/advance`）。
    //
    //   照 `invite` / `respond` 的写法（同一个 `apiRequest` ⇒ 同一份 token 注入/204/错误解析），
    //   只多两件事：
    //     ① 错误上的 `status` / `code` 由 `apiRequest` 统一挂上 ⇒ 上层可按 409 code 分流
    //        （`MOVEMENT_CONDENSED` 回落 `/invite` 等，见 movement-layer.js 的 pure 区）
    //     ② **不动** `invite` / `respond` 一行：凝缩兜底与旧珠仍走老路（施工令 §十八「新增，不替换」）
    //
    //   ★`clientRequestId` 只在调用方**确实持有**时才带（缺省由后端自己处理）——
    //     语义同 `invite`：同一次用户动作的重试沿用一个键。
    //   ★`advance` 的 `playerInput` 是**有才带**：空 ⇒ 不出这个键 ⇒ 后端不出 `[玩家]` 段（沉默=继续）。
    //     为什么不在这一层 trim 成空串再传：归一化（trim/压行/长度）是路由层的**唯一**校验点
    //     （`normalizePlayerInput`），前端再归一一次就是第二份判据（判例「单一校验点」）。
    open: ({ saveId, characterId, destination, customText, clientRequestId }) =>
        apiRequest('/movement/open', {
            method: 'POST',
            body: JSON.stringify({
                saveId,
                characterId,
                destination,
                ...(customText ? { customText } : {}),
                ...(clientRequestId ? { clientRequestId } : {})
            })
        }),

    advance: ({ saveId, entryId, action = 'continue', playerInput }) =>
        apiRequest('/movement/advance', {
            method: 'POST',
            body: JSON.stringify({
                saveId,
                entryId,
                action,
                ...(typeof playerInput === 'string' && playerInput.trim() ? { playerInput } : {})
            })
        }),

    // ★★E-03乙（Y-E2 定音）：在途续程**只读** GET（不迁位/不推进时间/不写新珠）。
    //   gameId 不传：后端从 UserSave 派生。
    active: ({ saveId }) =>
        apiRequest(`/movement/active?saveId=${encodeURIComponent(saveId)}`),

    // ★T-10 / G3（P1-20261021-G3 §一 G3-5）：行程回看**只读** GET。
    //   gameId 不传：后端从 UserSave 派生（跨档/跨游戏隔离，不信任前端）。
    journeys: ({ saveId, npcId, limit = 20, offset = 0 }) => {
        const params = new URLSearchParams();
        params.set('saveId', saveId);
        if (npcId) params.set('npcId', npcId);
        params.set('limit', String(limit));
        params.set('offset', String(offset));
        return apiRequest(`/movement/journeys?${params.toString()}`);
    }
};

// ===== 辰珠 / 观测台 =====
export const chronicleApi = {
    beads: (gameId, params = {}) => {
        const qs = new URLSearchParams(params).toString();
        return apiRequest(`/games/${encodeURIComponent(gameId)}/chronicle/v2/beads${qs ? '?' + qs : ''}`);
    },

    resonance: (gameId, params = {}) => {
        const qs = new URLSearchParams(params).toString();
        return apiRequest(`/games/${encodeURIComponent(gameId)}/chronicle/v2/resonance${qs ? '?' + qs : ''}`);
    },

    yaoTexts: (gameId, name) =>
        apiRequest(`/games/${encodeURIComponent(gameId)}/chronicle/hexagram/${encodeURIComponent(name)}/yao-texts`),

    // 获取时间线（角色最近经历等）
    timeline: (gameId, params = {}) => {
        const qs = new URLSearchParams(params).toString();
        return apiRequest(`/games/${encodeURIComponent(gameId)}/chronicle/v2/timeline${qs ? '?' + qs : ''}`);
    },

    // Y-P3-★2A（2026-08-22 雷定音）：角色面板专用经历珠端点——
    // 返回 { experiences[], houtian, acquiredHexagram }（爻位/变卦from→to/形相层全齐），
    // 端点带「经历-面板消费」生产针（消费侧实测锚）
    // MASTER-20260915-CHARCHRONICLE 批二（CC-5）：limit 可选——不传=后端默认 10（旧调用行为不变），
    // 角色志弹窗经历页签传 30（深读层），上限 50。
    experiencesPanel: (gameId, { saveId, characterId, limit } = {}) => {
        const params = { saveId, characterId };
        if (limit) params.limit = String(limit);
        const qs = new URLSearchParams(params).toString();
        return apiRequest(`/games/${encodeURIComponent(gameId)}/chronicle/experiences/panel?${qs}`);
    },

    // MASTER-20260915-CHARCHRONICLE 批二：角色志「独白」页签数据源——
    // 端点 = /chronicle/v2/subjective-beads（既有端点，本批加「封珠闸」：未封对话珠所在辰的独白不下发）。
    // 返回 { total, beads[] }，珠内含 subjective.reasoning（全文）/ resonance / drillMemories。
    subjectiveBeads: (gameId, { saveId, characterId, limit } = {}) => {
        const params = { saveId, characterId };
        if (limit) params.limit = String(limit);
        const qs = new URLSearchParams(params).toString();
        return apiRequest(`/games/${encodeURIComponent(gameId)}/chronicle/v2/subjective-beads?${qs}`);
    },

    // MASTER-20260915-CHARCHRONICLE 批三：触动提示卡取数——
    // 查「since 之后产生或被合并的经历珠」＝ 刚才这一封珠是否触动了谁（新只读端点·$or 双分支）。
    experienceTouch: (gameId, { saveId, since, limit } = {}) => {
        const params = { saveId, since };
        if (limit) params.limit = String(limit);
        const qs = new URLSearchParams(params).toString();
        return apiRequest(`/games/${encodeURIComponent(gameId)}/chronicle/v2/experience-touch?${qs}`);
    }
};

// ===== 世界 / 地图 =====
export const worldApi = {
    locations: (gameId, { saveId, year, month, day, hour } = {}) => {
        const params = { saveId };
        if (year !== undefined) params.year = year;
        if (month !== undefined) params.month = month;
        if (day !== undefined) params.day = day;
        if (hour !== undefined) params.hour = hour;
        const qs = new URLSearchParams(params).toString();
        return apiRequest(`/games/${encodeURIComponent(gameId)}/world/locations?${qs}`);
    },

    scenes: (gameId) =>
        // ★D-4 P0.1：显示面统一——附 `adjacentScenes[].domainTimeCost`（域型耗时）；编辑器不传该参数。
        apiRequest(`/games/${encodeURIComponent(gameId)}/scenes?withDomainCost=1`),

    worldbook: (gameId) =>
        apiRequest(`/games/${encodeURIComponent(gameId)}/worldbook`),

    // 获取场景瞬时天象（替代 celestial/current）
    moment: (sceneId, { gameId, saveId } = {}) => {
        const params = {};
        if (gameId) params.gameId = gameId;
        if (saveId) params.saveId = saveId;
        const qs = new URLSearchParams(params).toString();
        return apiRequest(`/scenes/${encodeURIComponent(sceneId)}/moment${qs ? '?' + qs : ''}`);
    }
};

// ===== 场景 =====
export const sceneApi = {
    get: (sceneId, { gameId } = {}) => {
        const qs = gameId ? `?gameId=${encodeURIComponent(gameId)}` : '';
        return apiRequest(`/scenes/detail/${encodeURIComponent(sceneId)}${qs}`);
    },

    // ★P2-β-1：相邻清单只读投影（cost 0/1；后端 buildAdjacentPlaces）
    adjacentPlaces: (sceneId, { gameId, limit = 12 } = {}) => {
        if (!gameId) return Promise.reject(new Error('gameId required'));
        const qs = limit ? `?limit=${encodeURIComponent(limit)}` : '';
        return apiRequest(`/games/${encodeURIComponent(gameId)}/scenes/${encodeURIComponent(sceneId)}/adjacent-places${qs}`);
    },

    // ★2026-09-21 口径收敛（雷定音「治本」）：**补传年月日** ——
    //   后端 `GET /scenes/:sceneId/characters` 原按"有没有 year/month/day"分成两条路，
    //   而本函数以前只透传 hour ⇒ 生产**一直走 legacy 分支**（只读档级档裸底稿、不回落全局档、
    //   不读特殊日程/爻变）⇒ 写侧建起的空底稿档级档会把角色**遮蔽为不在场**（银蕊实测事故）。
    //   现：把 gameTime 三件一并透传（undefined **不写进 query**，否则会传成字符串 "undefined"）。
    characters: (sceneId, { gameId, saveId, hour, year, month, day } = {}) => {
        const params = {};
        if (gameId) params.gameId = gameId;
        if (saveId) params.saveId = saveId;
        if (hour !== undefined && hour !== null) params.hour = hour;
        if (year !== undefined && year !== null) params.year = year;
        if (month !== undefined && month !== null) params.month = month;
        if (day !== undefined && day !== null) params.day = day;
        const qs = new URLSearchParams(params).toString();
        return apiRequest(`/scenes/${encodeURIComponent(sceneId)}/characters${qs ? '?' + qs : ''}`);
    }
};

// ===== 设置 =====
export const settingsApi = {
    get: () => apiRequest('/user/settings'),

    savePreferences: (data) =>
        apiRequest('/user/settings/preferences', {
            method: 'PUT',
            body: JSON.stringify(data)
        }),

    saveAIConfig: (data) =>
        apiRequest('/user/settings/ai-config', {
            method: 'PUT',
            body: JSON.stringify(data)
        })
};

// ===== Gallery V2 =====
export const galleryV2Api = {
    list: ({ gameId, characterId, type, tag } = {}) => {
        const params = {};
        if (gameId) params.gameId = gameId;
        if (characterId) params.characterId = characterId;
        if (type) params.type = type;
        if (tag) params.tag = tag;
        const qs = new URLSearchParams(params).toString();
        return apiRequest(`/gallery/v2${qs ? '?' + qs : ''}`);
    },

    match: ({ gameId, characterId, context, options }) =>
        apiRequest('/gallery/v2/match', {
            method: 'POST',
            body: JSON.stringify({ gameId, characterId, context, options })
        }),

    getCharacterCGs: (characterId, { gameId } = {}) => {
        const qs = gameId ? `?gameId=${encodeURIComponent(gameId)}` : '';
        return apiRequest(`/gallery/v2/character/${encodeURIComponent(characterId)}${qs}`);
    },

    incrementUsage: (id) =>
        apiRequest(`/gallery/v2/${encodeURIComponent(id)}/increment-usage`, {
            method: 'POST'
        })
};

// ===== AI 配置 / 预设 =====
export const aiConfigApi = {
    get: () => apiRequest('/user/ai-config'),

    save: (data) =>
        apiRequest('/user/ai-config', {
            method: 'POST',
            body: JSON.stringify(data)
        }),

    getPresets: () => apiRequest('/user/ai-config/presets'),

    savePreset: (preset) =>
        apiRequest('/user/ai-config/presets', {
            method: 'POST',
            body: JSON.stringify({ preset })
        })
};

// SCENE-OPENING-2026-0723: 角色日程批量查询
export const scheduleApi = {
    batchQuery: ({ gameId, saveId, characterIds, hour }) => {
        const params = { gameId, characterIds: characterIds.join(',') };
        if (saveId) params.saveId = saveId;
        if (hour !== undefined) params.hour = hour;
        const qs = new URLSearchParams(params).toString();
        return apiRequest(`/characters/schedules/batch?${qs}`);
    }
};
