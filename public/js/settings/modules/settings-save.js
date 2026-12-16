/**
 * Settings Save Module
 * 负责存档管理、游戏保存/发布/删除等操作
 */

// ==================== 存档管理系统（API优先） ====================
let _settingsSavesCache = [];
let _settingsSavesInitialized = false;

// ★TD-WRITEGUARD P2-7（2026-09-11 小地道）：本轮角色保存的**失败明细**（详见 `saveCharactersToBackend`
//   上方"失败面"段）。成功路径恒为**空数组** ⇒ 空数组时零提示、且不抑制"保存成功"文案（防误报）。
let _charSaveFailures = [];

async function initSettingsSaves() {
    if (_settingsSavesInitialized) return;
    const currentGameId = gameId || (typeof getCurrentWorld === 'function' ? getCurrentWorld() : null) || window.APP_CONFIG?.utils?.getCurrentGameId?.() || 'dahuang-jiuqiu';
    
    try {
        const params = currentGameId ? { gameId: currentGameId } : {};
        const result = await window.API.get('/user/saves', params);
        if (result.success) {
            _settingsSavesCache = (result.data?.saves || []).map(s => ({
                id: s._id || s.id,
                _id: s._id || s.id,
                name: s.name,
                description: s.description,
                world: s.gameId || currentGameId,
                messages: s.data?.dialogueHistory || s.data?.messages || [],
                favor: s.data?.characterStates || {},
                experiences: s.data?.experiences || [],
                config: s.data?.config || {},
                progress: s.data?.progress || {},
                createdAt: s.createdAt,
                updatedAt: s.updatedAt || s.createdAt,
                isBackendSave: true
            }));
        } else {
            _settingsSavesCache = [];
        }
    } catch (error) {
        console.warn('[SettingsSave] 从API加载存档失败，降级到本地:', error);
        // 尝试读取 SaveManager 的本地存档
        const localSaves = JSON.parse(localStorage.getItem('galgame_local_saves') || '[]');
        _settingsSavesCache = localSaves.filter(s => s.gameId === currentGameId).map(s => ({
            ...s,
            id: s._id || s.id,
            world: s.gameId || currentGameId,
            isBackendSave: false
        }));
        // 如果还没有，尝试迁移旧的 galgame_saves
        if (_settingsSavesCache.length === 0) {
            const oldSaves = JSON.parse(localStorage.getItem('galgame_saves') || '{}');
            _settingsSavesCache = oldSaves[currentGameId] || [];
        }
    }
    _settingsSavesInitialized = true;
}

function getSaves() {
    if (!_settingsSavesInitialized) {
        const currentGameId = gameId || (typeof getCurrentWorld === 'function' ? getCurrentWorld() : null) || 'dahuang-jiuqiu';
        const oldSaves = JSON.parse(localStorage.getItem('galgame_saves') || '{}');
        return oldSaves[currentGameId] || [];
    }
    return _settingsSavesCache;
}

async function saveSavesList(saves) {
    _settingsSavesCache = saves;
    // 不再写入旧的 galgame_saves，存档变更通过 API 单独处理
}

function getCurrentSaveData() {
    if (!currentSaveId) return null;
    const saves = getSaves();
    return saves.find(s => s.id === currentSaveId || s._id === currentSaveId) || null;
}

async function initSaveSelector() {
    const section = document.getElementById('saveSelectorSection');
    if (!section) return;
    section.style.display = document.body.classList.contains('user-view') ? 'block' : 'none';
    await initSettingsSaves();
    loadSaveOptions();
}

function loadSaveOptions() {
    const selector = document.getElementById('saveSelector');
    if (!selector) return;
    const saves = getSaves();
    let html = '<option value="">选择存档...</option>';
    saves.forEach(save => {
        const isCurrent = save.id === currentSaveId || save._id === currentSaveId;
        const msgCount = save.messages ? save.messages.length : 0;
        html += `<option value="${save.id || save._id}" ${isCurrent ? 'selected' : ''}>${isCurrent ? '★ ' : ''}${save.name} (${msgCount}条)</option>`;
    });
    selector.innerHTML = html;
    updateSaveInfo();
}

function updateSaveInfo() {
    const infoDiv = document.getElementById('saveInfo');
    if (!infoDiv) return;
    const save = getCurrentSaveData();
    infoDiv.innerHTML = save ? `上次游戏: ${new Date(save.updatedAt).toLocaleDateString('zh-CN')}` : '未选择存档';
}

function onSaveChange(saveId) {
    if (!saveId) return;
    currentSaveId = saveId;
    window.StateBridge.setCurrentSaveId(saveId);
    updateSaveInfo();
    showToast(`已切换到: ${getCurrentSaveData()?.name || '存档'}`, 'success');
    if (typeof loadUserConfig === 'function') {
        loadUserConfig();
    }
    // SETTINGS-P3-2026-0723: 皇极运行时数据（Chronicle 统计块）已移出 settings，原 loadHuangjiRuntimeData 刷新接线删除
    // 如果在角色日程配置页，刷新角色列表（按新 saveId 拉取）
    if (typeof loadCharactersForSchedule === 'function') {
        loadCharactersForSchedule();
    }
}

async function createNewSaveFromSettings() {
    const name = prompt('给新存档起个名字:', '存档 ' + (getSaves().length + 1));
    if (name === null) return;
    
    const currentGameId = gameId || (typeof getCurrentWorld === 'function' ? getCurrentWorld() : null) || window.APP_CONFIG?.utils?.getCurrentGameId?.() || 'dahuang-jiuqiu';
    
    const saveData = {
        name: name || '存档 ' + (getSaves().length + 1),
        description: '从设置页面创建的存档',
        gameId: currentGameId,
        data: {
            messages: [],
            characterStates: {},
            experiences: [],
            config: { memoryDepth: 10, coreMemorySlots: 5, autoSummarize: true, temperature: 0.7, maxTokens: 2000, model: 'deepseek-chat' },
            progress: { currentChapter: '', unlockedEvents: [], completedRoutes: [], playTime: 0 }
        },
        isAutoSave: false
    };
    
    try {
        const result = await window.API.post('/user/saves', saveData);
        if (result.success && result.data) {
            await initSettingsSaves();
            const newSaveId = result.data._id || result.data.id;
            currentSaveId = newSaveId;
            window.StateBridge.setCurrentSaveId(newSaveId);
            loadSaveOptions();
            showToast('新存档已创建', 'success');
            if (window.DataSync) window.DataSync.notify('saves', { gameId: currentGameId });
        } else {
            throw new Error(result.message || '创建存档失败');
        }
    } catch (error) {
        console.error('[SettingsSave] 创建存档失败:', error);
        showToast('创建存档失败: ' + error.message + '，将使用本地缓存', 'error');
        
        // 降级到本地缓存（与 SaveManager 兼容的格式）
        const localSave = {
            _id: 'save_local_' + Date.now(),
            id: 'save_local_' + Date.now(),
            name: saveData.name,
            description: saveData.description,
            gameId: currentGameId,
            data: saveData.data,
            isAutoSave: false,
            isLocal: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };
        const localSaves = JSON.parse(localStorage.getItem('galgame_local_saves') || '[]');
        localSaves.push(localSave);
        localStorage.setItem('galgame_local_saves', JSON.stringify(localSaves));
        
        await initSettingsSaves();
        currentSaveId = localSave.id;
        window.StateBridge.setCurrentSaveId(localSave.id);
        loadSaveOptions();
    }
}

// 自动保存游戏配置
// SETTINGS-P3-2026-0723: 仅保留 4 个活字段（title/subtitle/description/worldSetting），cover/background 死字段已删
const autoSaveGameConfig = debounce(async () => {
    if (!gameId) return;
    
    try {
        const gameData = {
            title: document.getElementById('gameTitle')?.value || '',
            subtitle: document.getElementById('gameSubtitle')?.value || '',
            description: document.getElementById('gameDescription')?.value || '',
            worldSetting: document.getElementById('gameWorldSetting')?.value || ''
        };
        
        const result = await window.API.put(`/games/${gameId}`, gameData);
        
        if (result.success) {
            console.log('[Settings] Game config auto-saved successfully');
            showToast('配置已自动保存', 'success');
        } else {
            console.error('[Settings] Auto-save failed:', result.message);
            showToast('自动保存失败: ' + result.message, 'error');
        }
    } catch (error) {
        console.error('[Settings] Auto-save error:', error);
        showToast('自动保存失败: ' + error.message, 'error');
    }
}, 1000); // 1秒防抖

// 初始化自动保存事件监听器
function initAutoSave() {
    // SETTINGS-P3-2026-0723: 死字段 gameCover/gameBackground 已删，仅绑定活字段
    const configFields = [
        'gameTitle',
        'gameSubtitle',
        'gameDescription',
        'gameWorldSetting'
    ];
    
    configFields.forEach(fieldId => {
        const field = document.getElementById(fieldId);
        if (field) {
            field.addEventListener('input', autoSaveGameConfig);
        }
    });
}

// ==================== 游戏操作 ====================
/**
 * ★G-4a：创建模式自动生成 slug（V1 遗留：POST /games 缺 slug ⇒ 400/创建死路）。
 * 规则：标题 ASCII 字母数字为主，空则 world；拼时间戳（36 进制）保唯一；只允许 alphanum、2..50。
 */
function buildCreateSlug(title) {
    const ascii = String(title || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 20);
    const base = ascii.length >= 2 ? ascii : 'world';
    return (base + Date.now().toString(36)).slice(0, 50);
}

async function saveGame() {
    try {
        // SETTINGS-P3-2026-0723: 仅保存 4 个活字段，cover/background 死字段已删
        const gameData = {
            title: document.getElementById('gameTitle').value,
            subtitle: document.getElementById('gameSubtitle').value,
            description: document.getElementById('gameDescription').value,
            worldSetting: document.getElementById('gameWorldSetting').value
        };
        
        let result;
        if (gameId) {
            result = await window.API.put(`/games/${gameId}`, gameData);
        } else {
            // ★G-4a：创建模式必须带 slug（createGame 校验 required + alphanum）
            result = await window.API.post('/games', { ...gameData, slug: buildCreateSlug(gameData.title) });
        }
        
        if (result.success) {
            const currentGameId = gameId || result.data?._id;
            
            // 保存角色到后端
            // ★TD-WRITEGUARD P2-7：每轮重置失败面（本函数内无角色可存时也必须清零，防上一轮残留误抑制成功文案）
            _charSaveFailures = [];
            if (currentGameId && characters.length > 0) {
                try {
                    await saveCharactersToBackend(currentGameId, characters);
                    console.log('[Settings] Characters saved to backend:', characters.length);
                } catch (err) {
                    console.error('[Settings] Failed to save characters:', err);
                    // ★TD-WRITEGUARD P2-7：异常也须成面（就地记录⇒向上传递），否则下方仍会谎报"保存成功"
                    _charSaveFailures = [{ name: '角色保存', reason: err && err.message ? err.message : err }];
                }
            }
            
            // ★TD-WRITEGUARD P2-7：存在失败条 ⇒ **不得**呈现"保存成功"（判例㉒·说谎报）。
            //   失败提示已由 saveCharactersToBackend / saveCharactersIndividually 弹出（**一条**汇总·不叠弹）。
            if (_charSaveFailures.length > 0) {
                console.warn('[Settings] 保存成功文案已抑制：本轮角色保存存在失败条', _charSaveFailures.length);
            } else {
                showToast(gameId ? '保存成功' : '创建成功', 'success');
            }
            
            if (!gameId && result.data?._id) {
                // 迁移 draft 中的角色到新游戏
                const draftChars = localStorage.getItem('game_draft_characters');
                if (draftChars) {
                    localStorage.setItem(`game_${result.data._id}_characters`, draftChars);
                    localStorage.removeItem('game_draft_characters');
                    console.log('[Settings] Migrated draft characters to new game:', result.data._id);
                }
                window.location.href = `settings.html?id=${result.data._id}`;
            }
        } else {
            showToast(result.message || '保存失败', 'error');
        }
    } catch (error) {
        showToast('保存失败: ' + error.message, 'error');
    }
}

/**
 * ★TD-WRITEGUARD P2-7（2026-09-11 小地道）· 角色保存**失败面**（施工令 §三 P2-7·判例㉒「说谎报」）
 *
 * 病灶：P2-3 让后端三条写路对 `birthTime.year < 100万` 一致拒绝后，本模块两条保存路
 * （批量主路 `saveCharactersToBackend` / 逐条回退路 `saveCharactersIndividually`）**只写 Console**
 * ⇒ 服务端拒绝而界面仍提示「保存成功」= 说谎报。
 *
 * 口径（最小改动·不新增依赖·纯前端·刷新即生效）：
 *   ① 失败面**用户可见** —— 复用现有 `showToast(msg, 'error')`（本模块「创建存档失败」分支已有先例）；
 *   ② 多条失败**只弹一条汇总**（失败条数 + 失败角色名 + 原因·原因截断 60 字），逐条明细仍走 console；
 *   ③ **成功路径零改动**（返回值形状 / `_id` 回填 / `localStorage` 全不动；无失败 ⇒ 零提示）。
 */

/** 失败原因单行化 + 截断（toast 不刷屏；console 里保留全文） */
function _shortCharSaveReason(reason, max) {
    const limit = max || 60;
    const s = String(reason === null || reason === undefined ? '' : reason).replace(/\s+/g, ' ').trim();
    if (!s) return '未知原因';
    return s.length > limit ? s.slice(0, limit) + '…' : s;
}

/** 组装**一条**汇总 error 文案（失败条数 + 失败角色名 + 原因） */
function buildCharSaveFailureMessage(failures) {
    const shown = failures.slice(0, 3).map(f => `${f.name || '(未命名)'}（${_shortCharSaveReason(f.reason)}）`);
    const rest = failures.length > shown.length ? ` …另 ${failures.length - shown.length} 条见控制台` : '';
    return `角色保存失败 ${failures.length} 条：${shown.join('；')}${rest}`;
}

/**
 * 记录本轮失败面并弹**一条**汇总 error 提示（返回失败明细）。
 * 空数组 ⇒ 不弹任何提示（回归防护：成功路径不得误报）。
 * @param {Array<{name?:string, reason?:string}>} failures 失败明细
 * @param {number} [fallbackCount] 服务端 `summary.failed`（明细缺失时的兜底计数·正常路二者恒等）
 */
function reportCharSaveFailures(failures, fallbackCount) {
    let list = failures || [];
    if (list.length === 0 && fallbackCount > 0) {
        list = [{ name: '(批量)', reason: `服务端报告 ${fallbackCount} 条失败，明细见控制台` }];
    }
    _charSaveFailures = list;
    if (list.length > 0) {
        showToast(buildCharSaveFailureMessage(list), 'error');
    }
    return list;
}

/**
 * ★TD-WRITEGUARD P2-8（2026-09-11 小地道）· 失败面**只读取用口**（施工令 §三 P2-8 要求 1）
 *
 * 为什么必须有这个口子：**调用方判不出失败**。
 *   · 批量主路 `saveCharactersToBackend` 的返回值 = `result.data`（形状不得改·P2-7 要求 2）；
 *   · 逐条回退路 `saveCharactersIndividually:390-402` **只在成功时 `push`** ⇒ 它返回的
 *     `results` **只含成功条** —— `response.data` 里**既没有失败条、也没有总数** ⇒ 靠返回值
 *     数不出来（`length < chars.length` 只是巧合，全成功与部分失败可能同为 0 条）。
 *   ⇒ 唯一可靠口径 = 本模块**本轮失败面** `_charSaveFailures`（由 `reportCharSaveFailures` 记账）。
 *
 * 口径：
 *   ① **只读** —— 不弹提示、不清状态、不改任何字段（弹提示是 P2-7 的职责，重复弹 = 刷屏）；
 *   ② 返回**副本** `[...]` —— 调用方改写副本**不得**影响模块内部状态（防止外部把失败面抹平后
 *      让后续调用方误判"本轮无失败"）；
 *   ③ 未开始记账的新模块实例 ⇒ 返回空数组（调用方据此走成功路径·零回归）。
 * @returns {Array<{name?:string, reason?:string}>} 本轮失败面**副本**
 */
function getCharSaveFailures() {
    return [..._charSaveFailures];
}

/**
 * 保存角色到后端
 */
async function saveCharactersToBackend(gameId, chars) {
    try {
        // 过滤掉null值，确保所有角色对象都有效
        const validChars = chars.filter(char => char != null);
        if (validChars.length !== chars.length) {
            console.warn('[Settings] Filtered out null characters:', chars.length - validChars.length);
        }
        
        // 为每个角色添加版本时间戳
        const charsWithVersion = validChars.map(char => ({
            ...char,
            meta: {
                ...char.meta,
                updatedAt: new Date().toISOString()
            }
        }));
        
        // 调试日志：检查发送前的数据
        console.log('[saveCharactersToBackend] About to send', charsWithVersion.length, 'characters');
        charsWithVersion.forEach((char, idx) => {
            console.log(`[saveCharactersToBackend] Character ${idx}: name=${char.name}, _id=${char._id || char.id || 'NONE'}`);
        });
        
        // 使用批量API端点
        const result = await window.API.post('/characters/batch', { characters: charsWithVersion, gameId: gameId });
        
        if (result.success) {
            console.log('[Settings] Characters batch saved successfully:', result.summary);
            
            // 检查是否有失败的角色
            const failedCount = result.summary?.failed || 0;
            // ★P3-b（小天道·2026-09-11）：`failures` 与失败面记账**提到分支外** —— 成功路（`failedCount===0`）
            //   也**必须**清空 `_charSaveFailures`。否则"上一轮残留 / 并发在飞的另一次保存"留下的失败条会
            //   **误抑制本轮真正成功那次的「保存成功」文案**（判例㉒ 的反面：把说谎报换成该报不报）。
            //   口径与逐条回退路 `saveCharactersIndividually` 末尾的 `reportCharSaveFailures(failures)`
            //   （**无条件**调用）保持一致；空数组 ⇒ 只清状态、零提示。
            const failures = [];
            if (failedCount > 0) {
                console.warn('[Settings] Some characters failed to save:', failedCount);
                // 记录失败的角色信息
                result.data.forEach((item, index) => {
                    if (!item.success) {
                        const failedName = item.name || charsWithVersion[index]?.name;
                        console.error('[Settings] Failed to save character:', failedName, item.error);
                        failures.push({ name: failedName, reason: item.error || item.message });
                    }
                });
                // ★TD-WRITEGUARD P2-7：失败面必须用户可见（判例㉒）—— 一条汇总 error 提示
                //   （含失败条数 + 角色名 + 原因）；上方 console.warn / console.error 逐条明细**保留**。
                //   ★此处**不再**让调用方呈现"保存成功"：失败明细同时记入 `_charSaveFailures`，由 `saveGame` 抑制成功文案。
            }
            // ★P3-b：**无条件**记账（成功路也要清零失败面，见上）。
            reportCharSaveFailures(failures, failedCount);
            
            // 更新本地角色的 _id和版本（如果是新创建的）
            result.data.forEach((item, index) => {
                if (item.success && item.id && charsWithVersion[index]) {
                    const charId = charsWithVersion[index]._id || charsWithVersion[index].id;
                    const isTempId = charId && charId.toString().startsWith('char_');
                    if (isTempId) {
                        charsWithVersion[index]._id = item.id;
                        charsWithVersion[index].id = item.id;
                    }
                }
            });
            
            // 更新 localStorage 中的角色数据
            localStorage.setItem(STORAGE_KEYS.CHARACTERS(gameId), JSON.stringify(charsWithVersion));
            
            // 更新本地characters数组
            chars.length = 0;
            chars.push(...charsWithVersion);
            
            // 更新 window.characters 确保数据同步
            window.characters = charsWithVersion;
            
            return result.data;
        } else {
            console.error('[Settings] Batch save failed:', result.message);
            throw new Error(result.message || '批量保存失败');
        }
    } catch (err) {
        console.error('[Settings] Failed to save characters to backend:', err);
        // 批量保存失败时，尝试逐个保存作为备份
        return await saveCharactersIndividually(gameId, chars);
    }
}

// 逐个保存角色（作为批量保存的备份）
async function saveCharactersIndividually(gameId, chars) {
    // 过滤掉null值，确保所有角色对象都有效
    const validChars = chars.filter(char => char != null);
    if (validChars.length !== chars.length) {
        console.warn('[Settings] Filtered out null characters in individual save:', chars.length - validChars.length);
    }
    
    const results = [];
    const failures = [];   // ★TD-WRITEGUARD P2-7：逐条回退路的失败面（原先**零用户可见提示**）
    
    for (const char of validChars) {
        // 为角色添加版本时间戳
        const charData = {
            ...char,
            gameId: gameId,
            meta: {
                ...char.meta,
                updatedAt: new Date().toISOString()
            }
        };
        
        // 如果有 _id 且不是临时 ID，则更新；否则创建
        const charId = char._id || char.id;
        const isTempId = charId && charId.toString().startsWith('char_');
        
        try {
            let result;
            if (charId && !isTempId) {
                // 更新现有角色
                result = await window.API.put(`/characters/${charId}`, charData);
            } else {
                // 创建新角色
                result = await window.API.post('/characters', charData);
            }
            if (result.success && result.data) {
                results.push(result.data);
                // 更新本地角色的 _id和版本（如果是新创建的）
                if (isTempId && result.data._id) {
                    char._id = result.data._id;
                    char.id = result.data._id;
                }
                // 更新本地角色的版本时间戳
                char.meta = {
                    ...char.meta,
                    updatedAt: new Date().toISOString()
                };
            } else {
                // ★TD-WRITEGUARD P2-7：非抛错型失败（`{success:false}`·后端 400 前的响应形态）
                //   此前被**静默吞掉** ⇒ 同样计入失败面（原因取后端 `error` / `message` 字段）
                const reason = result.error || result.message || '未知原因';
                console.error('[Settings] Failed to save character individually:', char.name, reason);
                failures.push({ name: char.name, reason: reason });
            }
        } catch (err) {
            console.error('[Settings] Failed to save character individually:', char.name, err);
            // ★TD-WRITEGUARD P2-7：逐条回退路原先只写 Console ⇒ 计入失败面（原因取异常的 `message`）
            failures.push({ name: char.name, reason: err && err.message ? err.message : err });
        }
    }
    
    // ★TD-WRITEGUARD P2-7：存在失败条 ⇒ 一条汇总 error 提示（含失败条数 + 角色名 + 原因）；
    //   全成功 ⇒ 零提示（回归防护）；上方 console.error 逐条明细**保留**。
    reportCharSaveFailures(failures);
    
    // 更新 localStorage 中的角色数据
    localStorage.setItem(STORAGE_KEYS.CHARACTERS(gameId), JSON.stringify(chars));
    
    return results;
}

async function publishGame() {
    if (!gameId) { showToast('请先保存游戏', 'error'); return; }
    if (!confirm('确定要发布这个世界吗？发布后其他玩家将可以看到。')) return;
    
    try {
        const result = await window.API.post(`/games/${gameId}/publish`);
        if (result.success) {
            showToast('已发布', 'success');
            if (typeof updateStatusUI === 'function') {
                updateStatusUI('published');
            }
        } else {
            showToast(result.message || '发布失败', 'error');
        }
    } catch (error) {
        showToast('发布失败', 'error');
    }
}

async function unpublishGame() {
    if (!gameId) return;
    if (!confirm('确定要下架这个世界吗？')) return;
    
    try {
        const result = await window.API.post(`/games/${gameId}/unpublish`);
        if (result.success) {
            showToast('已下架', 'success');
            if (typeof updateStatusUI === 'function') {
                updateStatusUI('draft');
            }
        }
    } catch (error) {
        showToast('操作失败', 'error');
    }
}

async function deleteGame() {
    if (!gameId) return;
    if (!confirm('确定要删除这个世界吗？此操作不可恢复！')) return;
    
    try {
        const result = await window.API.delete(`/games/${gameId}`);
        if (result.success) {
            showToast('已删除', 'success');
            setTimeout(() => window.location.href = 'index.html', 1500);
        }
    } catch (error) {
        showToast('删除失败', 'error');
    }
}

// ==================== 全局操作按钮绑定 ====================
function bindGlobalActionButtons() {
    if (typeof document === 'undefined') return;

    const bind = function (selector, handler) {
        const el = document.querySelector(selector);
        if (el) el.addEventListener('click', handler);
    };

    // SETTINGS-P3-2026-0723: V1 平台流按钮（viewToggle/preview/publish/unpublish）绑定已随按钮删除
    bind('#saveGameBtn', saveGame);
    bind('#deleteBtn', deleteGame);
    bind('[data-action="createNewSave"]', createNewSaveFromSettings);

    const saveSelector = document.getElementById('saveSelector');
    if (saveSelector) {
        saveSelector.addEventListener('change', function (e) {
            if (typeof onSaveChange === 'function') onSaveChange(e.target.value);
        });
    }
}

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindGlobalActionButtons);
    } else {
        bindGlobalActionButtons();
    }
}

// ==================== 导出到全局 ====================
if (typeof window !== 'undefined') {
    window.getCurrentSaveData = getCurrentSaveData;
    window.initSaveSelector = initSaveSelector;
    window.loadSaveOptions = loadSaveOptions;
    window.updateSaveInfo = updateSaveInfo;
    window.onSaveChange = onSaveChange;
    window.createNewSaveFromSettings = createNewSaveFromSettings;
    window.initAutoSave = initAutoSave;
    window.saveGame = saveGame;
    window.saveCharactersToBackend = saveCharactersToBackend;
    window.saveCharactersIndividually = saveCharactersIndividually;
    // ★TD-WRITEGUARD P2-8：失败面只读取用口（`character-v2-editor.js:412` 的调用方靠它判定失败条）
    window.getCharSaveFailures = getCharSaveFailures;
    window.publishGame = publishGame;
    window.unpublishGame = unpublishGame;
    window.deleteGame = deleteGame;
}
