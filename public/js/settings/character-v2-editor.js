/**
 * Character Card V2.0 Editor Extension
 * 薄壳：状态总线 + 模态框生命周期 + 保存/预览/事件委托。
 * 具体业务已拆分到 core/trigram-core.js 与 character-editor/ 子模块。
 */

const _CHAR_STORAGE_KEYS = (typeof window !== 'undefined' && window.APP_CONFIG?.KEYS) ||
    (typeof STORAGE_KEYS !== 'undefined' ? STORAGE_KEYS : {
        AI_PRESETS: 'galgame_ai_presets',
        AI_SELECTED_PRESET: 'ai_selected_preset'
    });

// ========== 中央状态总线 ==========
window.CharacterEditorState = {
    _exampleDialogues: [], _lorebookEntries: [], _charTab: 'archive',
    _mingPan: null, _cultivation: null,
    _hexagramOptions: [], _trigramOptions: [], _sixYao: [],
    _objectAnchors: { nearBody: '', farObject: '', celestial: '', geographic: '' },
    _observationProtocol: null, _acquiredDetailLevel: 'full',
    _selectedUpperTrigram: '坎', _selectedLowerTrigram: '坎',

    get currentExampleDialogues() { return this._exampleDialogues; }, set currentExampleDialogues(v) { this._exampleDialogues = v; },
    get currentLorebookEntries() { return this._lorebookEntries; }, set currentLorebookEntries(v) { this._lorebookEntries = v; },
    get currentCharTab() { return this._charTab; }, set currentCharTab(v) { this._charTab = v; },
    get currentMingPan() { return this._mingPan; }, set currentMingPan(v) { this._mingPan = v; },
    get currentCultivation() { return this._cultivation; }, set currentCultivation(v) { this._cultivation = v; },
    get currentHexagramOptions() { return this._hexagramOptions; }, set currentHexagramOptions(v) { this._hexagramOptions = v; },
    get currentTrigramOptions() { return this._trigramOptions; }, set currentTrigramOptions(v) { this._trigramOptions = v; },
    get currentSixYao() { return this._sixYao; }, set currentSixYao(v) { this._sixYao = v; },
    get currentObjectAnchors() { return this._objectAnchors; }, set currentObjectAnchors(v) { this._objectAnchors = v; },
    get currentObservationProtocol() { return this._observationProtocol; }, set currentObservationProtocol(v) { this._observationProtocol = v; },
    get currentAcquiredDetailLevel() { return this._acquiredDetailLevel; }, set currentAcquiredDetailLevel(v) { this._acquiredDetailLevel = v; },
    get selectedUpperTrigram() { return this._selectedUpperTrigram; }, set selectedUpperTrigram(v) { this._selectedUpperTrigram = v; },
    get selectedLowerTrigram() { return this._selectedLowerTrigram; }, set selectedLowerTrigram(v) { this._selectedLowerTrigram = v; },

    showToast: function(msg, type) { if (typeof showToast === 'function') showToast(msg, type); else alert(msg); },
    escapeHtml: function(str) {
        if (typeof escapeHtml === 'function') return escapeHtml(str);
        return String(str == null ? '' : str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#039;');
    },
    getStorageKey: function(key) { return _CHAR_STORAGE_KEYS[key]; },
    get api() { return window.API; },
    get gameId() { return window.gameId; }, set gameId(v) { window.gameId = v; },
    get characters() { return window.characters; }, set characters(v) { window.characters = v; },
    get editingCharacterId() { return window.editingCharacterId; }, set editingCharacterId(v) { window.editingCharacterId = v; }
};

if (!window.gameId) {
    const urlParams = new URLSearchParams(window.location.search);
    const gameIdFromUrl = urlParams.get('id');
    if (gameIdFromUrl) { window.gameId = gameIdFromUrl; console.log('[Character V2] Set gameId from URL:', gameIdFromUrl); }
}

function _val(id, fallback) {
    const el = document.getElementById(id);
    return el ? el.value : fallback;
}
function _trim(id) { return _val(id, '').trim(); }
function _int(id, fallback) { return parseInt(_val(id, fallback)) || fallback; }
function _bool(id) { const el = document.getElementById(id); return el ? el.checked : false; }

// ===== 出生时间书锚提示/校验（与 user-character.html 共用 shared/birth-time-guide.js） =====
const _charBirthTimeBookState = { gid: '', startTime: null, loaded: false };
function _charBirthBookGid() {
    if (window.gameId) return String(window.gameId);
    try {
        const params = new URLSearchParams(window.location.search);
        return params.get('id') || params.get('world') || '';
    } catch (_) { return ''; }
}
function _setCharBirthTimeHint(text) {
    const hint = document.getElementById('charBirthTimeHint');
    if (hint) hint.textContent = text;
}
async function loadCharacterBookStartTime(gid, force) {
    if (!gid || !window.DHBirthTimeGuide) return null;
    if (!force && _charBirthTimeBookState.gid === gid && _charBirthTimeBookState.loaded) return _charBirthTimeBookState.startTime;
    try {
        const calendar = await window.DHBirthTimeGuide.fetchBookCalendar(gid);
        const startTime = (calendar && calendar.startTime) || null;
        _charBirthTimeBookState.gid = gid;
        _charBirthTimeBookState.startTime = startTime;
        _charBirthTimeBookState.loaded = true;
        return startTime;
    } catch (_) {
        _charBirthTimeBookState.gid = gid;
        _charBirthTimeBookState.startTime = null;
        _charBirthTimeBookState.loaded = false;
        return null;
    }
}
async function refreshCharacterBirthTimeHint(forceGid) {
    const gid = forceGid || _charBirthBookGid();
    if (!window.DHBirthTimeGuide) { _setCharBirthTimeHint('出生时间提示模块未加载，请刷新页面重试。'); return null; }
    if (!gid) { _setCharBirthTimeHint('未确定本书（所属游戏），无法显示开场时间；出生时间不得晚于本书开场时间。'); return null; }
    _setCharBirthTimeHint('正在读取本书开场时间…');
    const startTime = await loadCharacterBookStartTime(gid, true);
    if (gid !== _charBirthBookGid()) return startTime;
    _setCharBirthTimeHint(window.DHBirthTimeGuide.birthTimeHint(startTime));
    return startTime;
}
async function validateCharacterBirthTimeAgainstBook(birthTime, gidOverride) {
    if (!birthTime || !window.DHBirthTimeGuide) return true;
    const gid = gidOverride || _charBirthBookGid();
    if (!gid) return true;
    let startTime = (_charBirthTimeBookState.gid === gid && _charBirthTimeBookState.loaded) ? _charBirthTimeBookState.startTime : null;
    if (_charBirthTimeBookState.gid !== gid || !_charBirthTimeBookState.loaded) startTime = await loadCharacterBookStartTime(gid, true);
    const verdict = window.DHBirthTimeGuide.validateBirthTime(birthTime, startTime);
    if (!verdict.ok) {
        if (typeof showToast === 'function') showToast(verdict.message, 'error');
        else alert(verdict.message);
        return false;
    }
    return true;
}
window.CharacterEditorBirthTime = {
    refreshHint: refreshCharacterBirthTimeHint,
    validate: validateCharacterBirthTimeAgainstBook,
    getStartTime: loadCharacterBookStartTime
};

function switchCharTab(tabName) {
    window.CharacterEditorState.currentCharTab = tabName;
    document.querySelectorAll('.char-tab-btn').forEach(btn => { btn.classList.toggle('active', btn.dataset.tab === tabName); });
    document.querySelectorAll('.char-tab-panel').forEach(panel => { panel.style.display = 'none'; });
    const target = document.getElementById('charTab-' + tabName);
    if (target) target.style.display = 'block';
}

function getCurrentCharacters() {
    let chars = window.characters || [];
    if (chars.length > 0) {
        const valid = chars.filter(c => c != null);
        if (valid.length !== chars.length) console.warn('[Character V2] Filtered null window.characters:', chars.length - valid.length);
        return valid;
    }
    const urlParams = new URLSearchParams(window.location.search);
    const possibleIds = [window.gameId, urlParams.get('id'), window.currentGame?._id, window.currentGame?.id].filter(Boolean);
    for (const gameId of possibleIds) {
        const saved = localStorage.getItem(STORAGE_KEYS.CHARACTERS(gameId));
        if (saved) {
            try {
                chars = JSON.parse(saved).filter(c => c != null);
                window.characters = chars; window.gameId = gameId;
                return chars;
            } catch (e) { console.error('[Character V2] Failed to load characters for', gameId, e); }
        }
    }
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.includes('_characters')) {
            try {
                const saved = localStorage.getItem(key);
                if (saved) { chars = JSON.parse(saved).filter(c => c != null); window.characters = chars; return chars; }
            } catch (e) {}
        }
    }
    return chars;
}

window.openCharacterModal = function(characterId) {
    characterId = characterId || null;
    const globalCharacters = getCurrentCharacters();
    console.log('[Character V2] openCharacterModal called, ID:', characterId, 'count:', globalCharacters.length);

    window.editingCharacterId = characterId;
    if (window.CharacterEditorBirthTime) window.CharacterEditorBirthTime.refreshHint();
    ['Lorebook','Hexagram','Celestial','Mingpan'].forEach(m => { const mod = window['CharacterEditor'+m]; if (mod) mod.reset(); });

    const s = window.CharacterEditorState;
    s.currentExampleDialogues = []; s.currentLorebookEntries = [];
    s.currentMingPan = null; s.currentCultivation = null;
    s.currentSixYao = []; s.currentObjectAnchors = { nearBody:'', farObject:'', celestial:'', geographic:'' };
    s.currentObservationProtocol = null; s.currentAcquiredDetailLevel = 'full';
    s.selectedUpperTrigram = '坎'; s.selectedLowerTrigram = '坎';

    const v2Fields = {
        charDescription:'', charScenario:'', charFirstMessage:'', charFaction:'', charLocation:'', charImportance:'auto', charShowOnWorldMap:'',
        charExampleStyle:'', charLinkMode:'MANUAL', charNoteContent:'', charNoteDepth:'0',
        charNoteFrequency:'1', charNoteRole:'system', charPostHistoryEnabled:false, charPostHistory:''
    };
    Object.entries(v2Fields).forEach(([id, val]) => { const el = document.getElementById(id); if (el) el[typeof val === 'boolean' ? 'checked' : 'value'] = val; });

    const hexFields = {
        charHexagramName:'', charHexagramSymbol:'', charHexagramUpper:'', charHexagramLower:'',
        charHexagramNumber:'6', charHexagramPosition:'', charHexagramOriginal:'',
        charHexagramTranslation:'', charHexagramQiAnchor:'', charHexagramXinAnchor:'', charHexagramXingAnchor:'',
        charAcquiredDetailLevel:'full'
    };
    Object.entries(hexFields).forEach(([id, val]) => { const el = document.getElementById(id); if (el) el.value = val; });

    switchCharTab('archive');
    if (window.CharacterEditorLorebook) window.CharacterEditorLorebook.render();
    if (window.CharacterEditorHexagram) window.CharacterEditorHexagram.render();
    if (window.CharacterEditorCelestial) window.CharacterEditorCelestial.render();
    if (window.CharacterEditorMingpan) window.CharacterEditorMingpan.render();

    if (characterId) {
        const char = globalCharacters.find(c => c._id === characterId || c.id === characterId);
        if (char) populateCharacterFormV2(char);
        else console.warn('[Character V2] Character not found:', characterId);
    } else {
        console.log('[Character V2] Creating new character');
    }

    const overlay = document.getElementById('characterModalOverlay');
    if (overlay) {
        overlay.style.display = 'flex'; overlay.classList.add('show');
        const title = document.querySelector('#characterModal .modal-title');
        if (title) title.textContent = characterId ? '🎭 编辑角色' : '🎭 新建角色';
    }
    if (typeof updateFavorLevel === 'function') updateFavorLevel(_val('charFavor', 50));
    if (typeof updateTrustLevel === 'function') updateTrustLevel(_val('charTrust', 50));
};

// ★D7e（丙案·归象物）：象物 tab 的「近取诸身」入口（档级·按存档编辑）
window.openNearBodyObjectsEditor = function () {
    try {
        if (!window.DHConstitution) { alert('近身应物编辑器未加载'); return; }
        var cid = window.editingCharacterId;
        if (!cid) { alert('请先保存角色，再编辑近身应物'); return; }
        var list = (typeof getCurrentCharacters === 'function' ? getCurrentCharacters() : []) || [];
        var ch = list.find(c => (c._id || c.id) === cid) || null;
        window.DHConstitution.open({
            gameId: (ch && ch.gameId) || window.gameId,
            characterId: cid,
            characterName: ch && ch.name
        });
    } catch (e) { console.warn('[Character V2] 近身应物入口失败:', e && e.message); }
};

function populateCharacterFormV2(char) {
    if (!char) { console.warn('[Character V2] populateCharacterFormV2: char is null'); return; }

    document.getElementById('charName').value = char.name || '';
    document.getElementById('charColor').value = char.visual?.color || '#8a6d3b';
    document.getElementById('charColorPicker').value = char.visual?.color || '#8a6d3b';
    document.getElementById('charAvatar').value = char.visual?.avatar || '';
    document.getElementById('charKeys').value = (char.activation?.keys || []).join(', ');
    document.getElementById('charPriority').value = char.activation?.priority || 100;
    var fvEl = document.getElementById('charFavor'); if (fvEl) fvEl.value = char.relationship?.favor || char.favor || 50;
    var trEl = document.getElementById('charTrust'); if (trEl) trEl.value = char.relationship?.trust || char.trust || 50;
    // P1-2026-0714-MOOD-DUAL-WRITE：顶层 char.mood 为权威路径，relationship.mood 仅作兼容回退
    document.getElementById('charMood').value = char.mood || char.relationship?.mood || '平静';

    const emotionCGs = char.visual?.emotionCGs || {};
    ['calm','happy','angry','sad','surprise','hurt','shy','serious'].forEach(key => {
        const cap = key.charAt(0).toUpperCase() + key.slice(1);
        document.getElementById('charEmotion' + cap).value = emotionCGs[key] || '';
        if (typeof updateEmotionPreview === 'function') updateEmotionPreview('charEmotion' + cap, 'previewEmotion' + cap);
    });

    // AIVOICE · role 音色三件套回显（visual.voice）
    const voice = char.visual?.voice || {};
    if (document.getElementById('charVoiceProvider')) document.getElementById('charVoiceProvider').value = voice.provider || 'mimo';
    if (document.getElementById('charVoiceId')) document.getElementById('charVoiceId').value = voice.voiceId || '';
    if (document.getElementById('charVoiceDesign')) document.getElementById('charVoiceDesign').value = voice.voiceDesign || '';

    if (char.core) {
        document.getElementById('charLocation').value = char.core.worldConnection?.location || '';
        // FACTION-T18：叙事重要性回显（auto 默认；core/important/background 显式）
        var impEl = document.getElementById('charImportance');
        if (impEl) impEl.value = char.core.worldConnection?.importance || 'auto';
    } else {
        var locEl = document.getElementById('charLocation'); if (locEl) locEl.value = char.location || '';
    }
    // TD-20261230-MAP-CHARACTER-LAYER-2：大地图头像显示三态回显（严格 === true / === false；未设置/null/缺键/非布尔 → 空串=跟随默认）
    var sowmEl = document.getElementById('charShowOnWorldMap');
    if (sowmEl) {
        var sowmRaw = char.core?.worldConnection?.showOnWorldMap;
        sowmEl.value = sowmRaw === true ? 'true' : sowmRaw === false ? 'false' : '';
    }
    // TD-FACTION-P2：势力下拉填充+回显（实体 factionId 优先 → legacy 字符串按名匹配 → 散修）
    fcEdPopulateFactionSelect(fcEdResolveSelectValue(char));
    const fcSel = _fcEdSelect();
    if (fcSel) {
        fcSel.__fcChar = char;   // 当前编辑角色挂元素上（模态复用，闭包会陈旧）
        if (!fcSel.__fcBound) {
            fcSel.__fcBound = true;
            fcSel.addEventListener('change', () => { fcEdOnFactionChange(fcSel.__fcChar); fcEdPopulateTitleSelect(fcSel.value, ''); });
        }
    }
    // TD-FACTIONREL-RANK：谱系称号下拉填充+回显（依所属势力 memberRoles·用名非ID）
    if (typeof fcEdPopulateTitleSelect === 'function') {
        fcEdPopulateTitleSelect(fcEdResolveSelectValue(char), char.factionTitle || '');
    }

    document.getElementById('charGender').value = char.gender || 'unknown';
    if (char.cultivation) {
        document.getElementById('charCultivationRealm').value = char.cultivation.realm || '练气';
        document.getElementById('charCultivationStage').value = char.cultivation.stage || 1;
        window.CharacterEditorState.currentCultivation = {
            realm: char.cultivation.realm || '练气', stage: char.cultivation.stage || 1, stageProgress: char.cultivation.stageProgress || 0
        };
    }

    if (window.CharacterEditorMingpan) window.CharacterEditorMingpan.loadFromCharacter(char);
    if (window.CharacterEditorLorebook) window.CharacterEditorLorebook.loadFromCharacter(char);
    if (window.CharacterEditorHexagram) window.CharacterEditorHexagram.loadFromCharacter(char);
    if (window.CharacterEditorCelestial) window.CharacterEditorCelestial.loadFromCharacter(char);

    const s = window.CharacterEditorState;
    const hexData = window.CharacterEditorHexagram ? window.CharacterEditorHexagram.getData() : {};
    if (hexData.congenital && hexData.congenital.hexagram) {
        const h = hexData.congenital.hexagram, t = hexData.congenital.hexagramText || {};
        document.getElementById('charHexagramName').value = h.name || '';
        document.getElementById('charHexagramSymbol').value = h.symbol || '';
        document.getElementById('charHexagramNumber').value = h.primordialNumber || 6;
        document.getElementById('charHexagramPosition').value = h.shaoYongPosition || '';
        document.getElementById('charHexagramUpper').value = h.upperTrigram || '坎';
        document.getElementById('charHexagramLower').value = h.lowerTrigram || '坎';
        document.getElementById('charHexagramOriginal').value = t.original || '';
        document.getElementById('charHexagramTranslation').value = t.translation || '';
        document.getElementById('charHexagramQiAnchor').value = t.qiAnchor || '';
        document.getElementById('charHexagramXinAnchor').value = t.xinAnchor || '';
        document.getElementById('charHexagramXingAnchor').value = t.xingAnchor || '';
    }
    s.currentSixYao = hexData.sixYao || [];
    s.currentObservationProtocol = hexData.observationProtocol || null;
    s.currentAcquiredDetailLevel = (hexData.acquired && hexData.acquired.detailLevel && hexData.acquired.detailLevel.type) || 'full';
    document.getElementById('charAcquiredDetailLevel').value = s.currentAcquiredDetailLevel;

    const celestialData = window.CharacterEditorCelestial ? window.CharacterEditorCelestial.getData() : {};
    s.currentObjectAnchors = celestialData.objectAnchors || { nearBody:'', farObject:'', celestial:'', geographic:'' };

    const loreData = window.CharacterEditorLorebook ? window.CharacterEditorLorebook.getData() : {};
    s.currentExampleDialogues = loreData.exampleDialogues || [];
    s.currentLorebookEntries = loreData.lorebookEntries || [];
    // V3 removed the legacy charExampleStyle input while examples.style is still a live Prompt field.
    // Guard both legacy controls: non-empty styles must not throw when their DOM host is absent.
    const exampleStyleEl = document.getElementById('charExampleStyle');
    if (char.examples && char.examples.style && exampleStyleEl) exampleStyleEl.value = char.examples.style;
    const linkModeEl = document.getElementById('charLinkMode');
    if (char.lorebook && linkModeEl) linkModeEl.value = char.lorebook.linkMode || 'MANUAL';

    if (window.CharacterEditorLorebook) window.CharacterEditorLorebook.render();
    if (window.CharacterEditorHexagram) {
        window.CharacterEditorHexagram.renderTrigramSelectors();
        window.CharacterEditorHexagram.updateHexagramDisplay();
        window.CharacterEditorHexagram.renderSixYao();
    }
    if (window.CharacterEditorCelestial) window.CharacterEditorCelestial.render();
    if (window.CharacterEditorHexagram) window.CharacterEditorHexagram.renderObservationProtocol();

    if (typeof updateFavorLevel === 'function') updateFavorLevel(char.relationship?.favor || char.favor || 50);
    if (typeof updateTrustLevel === 'function') updateTrustLevel(char.relationship?.trust || char.trust || 50);
}

/** 表单当前出生时间是否等于已缓存命盘的 birthTime（八维）。 */
function _sameBirthTime(a, b) {
    if (!a || !b) return false;
    if (window.DHBirthTimeGuide && typeof window.DHBirthTimeGuide.compareTime === 'function') {
        const na = window.DHBirthTimeGuide.normalizeTime(a);
        const nb = window.DHBirthTimeGuide.normalizeTime(b);
        return !!(na && nb) && window.DHBirthTimeGuide.compareTime(na, nb) === 0;
    }
    return ['origin', 'epoch', 'cycle', 'era', 'year', 'month', 'day', 'hour']
        .every(k => Number(a[k] || (k === 'hour' ? 0 : 1)) === Number(b[k] || (k === 'hour' ? 0 : 1)));
}

/**
 * P3 F1/F2 窄修：保存前必须校验**当前表单**的出生时间，并且校验通过后才派生/替换命盘。
 * - 不先调 deriveMingPan 再校验（否则错值被缓存，改对后再次保存仍用旧错值）；
 * - 已缓存命盘 + 表单改成另一合法值时，重新派生，不能“报成功却保存旧命盘/丢修改”。
 * 留空保留既有 currentMingPan（显式清空按钮才置 null），是既有语义。
 */
async function _prepareMingPanForSave(globalGameId) {
    const mod = window.CharacterEditorMingpan;
    const current = mod ? mod.getData().mingPan : null;
    const formBirth = mod && typeof mod.readBirthTimeFromForm === 'function' ? mod.readBirthTimeFromForm() : null;
    if (!formBirth) return { ok: true, mingPan: current };
    if (window.CharacterEditorBirthTime) {
        const ok = await window.CharacterEditorBirthTime.validate(formBirth, globalGameId);
        if (!ok) return { ok: false, mingPan: null };
    }
    if (current && current.birthTime && _sameBirthTime(formBirth, current.birthTime)) return { ok: true, mingPan: current };
    if (mod && typeof mod.deriveMingPan === 'function') {
        const derived = mod.deriveMingPan(formBirth, _val('charGender', 'unknown'), _val('charCultivationRealm', ''));
        return { ok: true, mingPan: derived };
    }
    return { ok: true, mingPan: current };
}

function _ensureCelestial() {
    if (!window.CharacterEditorCelestial) return { nearBody:'', farObject:'', celestial:'', geographic:'' };
    let data = window.CharacterEditorCelestial.getData();
    if (!data.objectAnchors.celestial || !data.objectAnchors.celestial.star) {
        const upper = (window.CharacterEditorHexagram && window.CharacterEditorHexagram.selectedUpperTrigram)
            || _val('charHexagramUpper', '坎');
        data.objectAnchors.celestial = window.CharacterEditorCelestial.deriveDefaultCelestial(upper);
        window.CharacterEditorCelestial.currentObjectAnchors = data.objectAnchors;
    }
    return data.objectAnchors;
}

window.saveCharacter = async function() {
    const name = _trim('charName');
    if (!name) { if (typeof showToast === 'function') showToast('请输入角色名称', 'error'); else alert('请输入角色名称'); return; }

    const charId = window.editingCharacterId;
    let globalGameId = window.gameId;
    if (!globalGameId) {
        const urlParams = new URLSearchParams(window.location.search);
        globalGameId = urlParams.get('id') || urlParams.get('world') || 'draft';
    }
    const hexData = window.CharacterEditorHexagram ? window.CharacterEditorHexagram.getData() : {};
    const loreData = window.CharacterEditorLorebook ? window.CharacterEditorLorebook.getData() : {};
    const objectAnchors = _ensureCelestial();
    const preparedMingPan = await _prepareMingPanForSave(globalGameId);
    if (!preparedMingPan.ok) return;
    const mingPan = preparedMingPan.mingPan;
    let globalCharacters = window.characters || [];
    if (!Array.isArray(globalCharacters)) globalCharacters = [];

    // 编辑模式下保留原角色的核心字段，避免 settings.html 中不存在的输入框清空已有数据
    const existingChar = charId ? globalCharacters.find(c => c._id === charId || c.id === charId) : null;
    const existingCore = existingChar?.core || {};
    const existingVisual = existingChar?.visual || {};

    // TD-FACTION-P2：势力下拉读值（双写：factionId/factionRole 实体引用 + worldConnection.faction 字符串保【所属】prompt）
    const fcSel2 = fcEdReadSelection(existingChar);
    // FACTION-T18：rank 保留既有（数据回填脚本写入，编辑器不重写；缺失由后端 Schema 默认 outsider），importance 读下拉
    // TD-20261230-MAP-CHARACTER-LAYER-2：大地图头像显示三态写入——'true'→true、'false'→false、空串（默认）→null。
    //   批1 ensureV2Structure 仅显式布尔才写键；空态发 null 使批存（POST /characters/batch，不先 deepMerge）与
    //   单条 PUT（deepMerge 覆盖旧值）都能真正清除键；绝不把未设置写成 false。
    const sowmSel = _val('charShowOnWorldMap', '');
    const showOnWorldMapValue = sowmSel === 'true' ? true : sowmSel === 'false' ? false : null;
    const coreWorld = {
        faction: fcSel2.factionName,
        location: _trim('charLocation'),
        rank: existingCore.worldConnection?.rank,
        importance: _val('charImportance', 'auto'),
        showOnWorldMap: showOnWorldMapValue
    };
    // ★乙案 2026-11-12：favor/trust/mood 已按去数值化宪章退役，编辑器不再有 charFavor/charTrust 输入框。
    //   旧实现在字段缺失时 _int(id, 50) 会把旧值静默重置为 50 —— 这里必须保留既有值（发现的旧坑）。
    const existingFavor = existingChar?.relationship?.favor ?? existingChar?.favor;
    const existingTrust = existingChar?.relationship?.trust ?? existingChar?.trust;
    const existingMood = existingChar?.relationship?.mood ?? existingChar?.mood;
    const favor = _int('charFavor', existingFavor != null ? existingFavor : 50);
    const trust = _int('charTrust', existingTrust != null ? existingTrust : 50);
    const mood = _val('charMood', existingMood || '平静');
    // BUG-2026-0720-V1-LEGACY-POLLUTION: 移除 V1 输入框（charDescription/charPersonality/charScenario/charFirstMessage）
    // V3 角色用 congenital/observationProtocol 等象数字段定义，不再需要 V1 简单描述
    // 如后续需要描述/性格字段，应基于 V3 象数体系重新设计，而非恢复 V1 输入框
    const core = {
        worldConnection: coreWorld
    };
    const char = {
        name: name,
        factionId: fcSel2.factionId,        // TD-FACTION-P2：势力实体引用
        factionRole: fcSel2.factionRole,    // rogue/member/leader 三态
        // TD-FACTIONREL-RANK：谱系称号（身份层·用名非ID·若编辑器有 charFactionTitle 下拉则读·否则保留既有）
        factionTitle: _val('charFactionTitle', existingChar?.factionTitle || ''),
        visual: {
            avatar: _trim('charAvatar'), cover: existingVisual.cover || '', color: _trim('charColor'),
            emotionCGs: {
                calm: _trim('charEmotionCalm'), happy: _trim('charEmotionHappy'), angry: _trim('charEmotionAngry'),
                sad: _trim('charEmotionSad'), surprise: _trim('charEmotionSurprise'), hurt: _trim('charEmotionHurt'),
                shy: _trim('charEmotionShy'), serious: _trim('charEmotionSerious')
            },
            // AIVOICE · 角色音色三件套（visual.voice）
            voice: {
                provider: _val('charVoiceProvider', 'mimo'),
                voiceId: _trim('charVoiceId'),
                voiceDesign: _trim('charVoiceDesign')
            }
        },
        core: core,
        activation: { keys: (_val('charKeys', (existingChar?.activation?.keys || []).join(','))).split(/[,，]/).map(k => k.trim()).filter(Boolean), priority: _int('charPriority', existingChar?.activation?.priority ?? 100), enabled: true },
        // ★乙案：examples.dialogues = 作者预览（不接叙事）；无 UI 时保留既有，勿清空
        examples: {
            style: _trim('charExampleStyle') || existingChar?.examples?.style || '',
            dialogues: (loreData.exampleDialogues && loreData.exampleDialogues.length)
                ? loreData.exampleDialogues
                : (existingChar?.examples?.dialogues || [])
        },
        // ★乙案：角色 lorebook = 早期“角色专属设定”作者辅助（不接叙事）；无输入时保留既有
        lorebook: {
            entries: (loreData.lorebookEntries && loreData.lorebookEntries.length)
                ? loreData.lorebookEntries
                : (existingChar?.lorebook?.entries || []),
            linkMode: _val('charLinkMode', existingChar?.lorebook?.linkMode || 'MANUAL'),
            linkedEntryIds: existingChar?.lorebook?.linkedEntryIds || []
        },
        // ★乙案：injection.* = V1 注入器残留（无 prompt 读者）；UI 未渲染时保留旧值，勿静默清空
        injection: {
            characterNote: {
                content: _trim('charNoteContent') || existingChar?.injection?.characterNote?.content || '',
                depth: _int('charNoteDepth', existingChar?.injection?.characterNote?.depth ?? 0),
                frequency: _int('charNoteFrequency', existingChar?.injection?.characterNote?.frequency ?? 1),
                role: _val('charNoteRole', existingChar?.injection?.characterNote?.role || 'system')
            },
            postHistory: {
                content: _trim('charPostHistory') || existingChar?.injection?.postHistory?.content || '',
                enabled: _bool('charPostHistoryEnabled') || Boolean(existingChar?.injection?.postHistory?.enabled)
            }
        },
        congenital: {
            hexagram: hexData.congenital ? hexData.congenital.hexagram : {
                name: _trim('charHexagramName'), symbol: _trim('charHexagramSymbol'), primordialNumber: _int('charHexagramNumber', 6),
                shaoYongPosition: _trim('charHexagramPosition'), upperTrigram: (window.CharacterEditorHexagram && window.CharacterEditorHexagram.selectedUpperTrigram) || _val('charHexagramUpper', '坎'),
                lowerTrigram: (window.CharacterEditorHexagram && window.CharacterEditorHexagram.selectedLowerTrigram) || _val('charHexagramLower', '坎')
            },
            hexagramText: hexData.congenital ? hexData.congenital.hexagramText : {
                original: _trim('charHexagramOriginal'), translation: _trim('charHexagramTranslation'), qiAnchor: _trim('charHexagramQiAnchor'),
                xinAnchor: _trim('charHexagramXinAnchor'), xingAnchor: _trim('charHexagramXingAnchor')
            },
            sixYao: hexData.sixYao || [], objectAnchors: objectAnchors
        },
        observationProtocol: hexData.observationProtocol || { language: { sentencePattern:'', punctuation:'', metaphor:'' }, senses: [], timeSense:'', heatLeak: { point:'', channel:'', trigger:'' }, coldShell: { point:'', channel:'', trigger:'' }, narrativeRhythm:'', oppositeAlert: { name:'', symptoms: [] }, authorOverrides: {} },
        acquired: { currentHexagram: _trim('charHexagramName'), yaoOffsets: {}, trajectory: [], detailLevel: { type: _val('charAcquiredDetailLevel', 'full'), description: '', tokens: 0 } },
        gender: _val('charGender', 'unknown'),
        cultivation: { realm: _val('charCultivationRealm', '练气'), stage: _int('charCultivationStage', 1), stageProgress: window.CharacterEditorState.currentCultivation?.stageProgress || 0 },
        mingPan: mingPan,
        relationship: { favor: favor, trust: trust, mood: mood },
        meta: { description: '', tags: [], creator: '', version: '2.0.0', updatedAt: new Date().toISOString() },
        gameId: globalGameId !== 'draft' ? globalGameId : null,
        color: _trim('charColor'), image: _trim('charAvatar'), imageFit: 'cover', enabled: true,
        favor: favor, trust: trust, mood: mood,
        _legacy: {
            color: _trim('charColor'), image: _trim('charAvatar'),
            keys: (_val('charKeys', '')).split(/[,，]/).map(k => k.trim()).filter(Boolean), priority: _int('charPriority', 100), enabled: true
        },
        _id: charId || 'char_' + Date.now()
    };

    // prompt 依赖 char 自身完整结构，必须在对象构造完成后赋值（避免 TDZ）
    char.prompt = window.buildCharacterPrompt(char);
    if (char._legacy) char._legacy.prompt = char.prompt;

    if (!charId) char.meta.createdAt = new Date().toISOString();

    if (charId) {
        const idx = globalCharacters.findIndex(c => c._id === charId || c.id === charId);
        if (idx >= 0) { char.meta.createdAt = globalCharacters[idx].meta?.createdAt || char.meta.createdAt; globalCharacters[idx] = char; }
        else globalCharacters.push(char);
    } else {
        globalCharacters.push(char);
    }

    window.characters = globalCharacters;
    if (typeof characters !== 'undefined') characters = globalCharacters;

    if (globalGameId) {
        const storageKey = typeof STORAGE_KEYS !== 'undefined' && typeof STORAGE_KEYS.CHARACTERS === 'function' ? STORAGE_KEYS.CHARACTERS(globalGameId) : `galgame_${globalGameId}_characters`;
        try {
            localStorage.setItem(storageKey, JSON.stringify(globalCharacters));
            console.log('[Character V2] Saved to localStorage:', storageKey, 'count:', JSON.parse(localStorage.getItem(storageKey)).length);
        } catch (e) { console.error('[Character V2] localStorage save failed:', e); }
    } else { console.error('[Character V2] gameId is null, cannot save to localStorage'); }

    // ★TD-WRITEGUARD P2-8（2026-09-11 小地道）：**失败条判不出来于返回值**——逐条回退路
    //   `saveCharactersIndividually` **只在成功时 push** ⇒ 其返回值只含成功条、`response.data` 里
    //   既无失败条也无总数。唯一可靠口径 = `settings-save.js` 的失败面只读取用口
    //   `getCharSaveFailures()`（返回副本·见该模块 P2-8 注释）。**不得**改用返回值长度/形状判定。
    let charSaveHadFailures = false;
    if (globalGameId && globalGameId !== 'draft') {
        try {
            if (typeof saveCharactersToBackend === 'function') { await saveCharactersToBackend(globalGameId, globalCharacters); console.log('[Character V2] Synced to backend:', globalCharacters.length); }
            else console.warn('[Character V2] saveCharactersToBackend not available');
        } catch (err) { console.error('[Character V2] Backend sync failed:', err); }
        // 取用口缺失（旧缓存/未加载 settings-save.js）⇒ 保持改前行为（不误抑制·零回归）
        charSaveHadFailures = typeof getCharSaveFailures === 'function' && getCharSaveFailures().length > 0;
    }

    const overlay = document.getElementById('characterModalOverlay');
    if (overlay) { overlay.classList.remove('show'); setTimeout(() => overlay.style.display = 'none', 300); }
    if (typeof renderCharacterList === 'function') { renderCharacterList(); console.log('[Character V2] Character list refreshed'); }
    // ★TD-WRITEGUARD P2-8：**仅当失败面为空**才弹成功文案。存在失败条时：
    //   ① **不弹**「角色已更新」/「角色已创建」（否则与 P2-7 的 error 并存 = 说谎报）；
    //   ② **不再弹第二条**提示——失败原因已由 P2-7 的 `reportCharSaveFailures` 弹过（重复弹 = 刷屏）；
    //   ③ 模态框照常关闭、本地缓存照常先写（既有行为不动），只把"成功"这句话收回。
    if (charSaveHadFailures) {
        console.warn('[Character V2] 成功文案已抑制：本轮角色保存存在失败条（原因见上一条 error 提示）');
    } else {
        if (typeof showToast === 'function') showToast(charId ? '角色已更新' : '角色已创建', 'success');
        else alert(charId ? '角色已更新' : '角色已创建');
    }
    console.log('[Character V2] Save completed:', char.name, 'ID:', char._id);
};

window.closeCharacterModal = function() {
    const overlay = document.getElementById('characterModalOverlay');
    if (overlay) { overlay.classList.remove('show'); setTimeout(() => overlay.style.display = 'none', 300); }
};

window.buildCharacterPromptFromData = function(data) {
    const detailLevel = data.acquired?.detailLevel?.type || 'full';
    const name = data.name || '未命名';
    const c = data.congenital || {};
    const hexagram = c.hexagram || {};
    const hexagramText = c.hexagramText || {};
    const parts = [`【${name}】${hexagram.symbol || ''} ${hexagram.name || ''}`.trim()];

    // core 详细人设
    // BUG-2026-0720-V1-LEGACY-POLLUTION: 移除 V1 注入（description/personality/scenario/goal/abilities/items/firstMessage）
    // V3 角色用 congenital/hexagramText/sixYao/observationProtocol 等象数字段定义，不再注入 V1 简单描述
    // 回归监控：如发现 prompt 中缺少角色基础信息，检查是否需要从 congenital.hexagramText 补充
    const core = data.core || {};
    if (core.worldConnection?.faction || core.worldConnection?.location) {
        const faction = core.worldConnection?.faction || '无';
        const location = core.worldConnection?.location || '未知';
        parts.push('\n【所属】' + faction + ' | ' + location);
    }
    if (data.examples?.style || core.examples?.style) {
        parts.push('\n【说话风格】' + (data.examples?.style || core.examples?.style));
    }

    // 本命卦
    if (hexagram.name) {
        if (hexagramText.original || hexagramText.translation) {
            parts.push('\n【卦辞】' + (hexagramText.original || ''));
            if (hexagramText.translation) parts.push('【相译】' + hexagramText.translation);
        }
        if (hexagramText.qiAnchor || hexagramText.xinAnchor || hexagramText.xingAnchor) {
            parts.push('\n【卦辞锚点】');
            if (hexagramText.qiAnchor) parts.push('  气锚（角色的气场基调）：' + hexagramText.qiAnchor);
            if (hexagramText.xinAnchor) parts.push('  心锚（角色的核心执念）：' + hexagramText.xinAnchor);
            if (hexagramText.xingAnchor) parts.push('  形锚（角色的形体总纲）：' + hexagramText.xingAnchor);
        }
    }

    // 六爻
    const sixYao = c.sixYao || [];
    if (sixYao.length > 0 && detailLevel !== 'minimal') {
        parts.push('\n【六爻·身体时间轴】');
        sixYao.forEach(function(yao) {
            if (!(yao.physicalDetail || yao.spatialEvent || yao.systemXin || yao.systemXing)) return;
            if (detailLevel === 'medium') {
                const short = (yao.physicalDetail || '').substring(0, 50);
                parts.push('·' + yao.position + '：' + short + (yao.physicalDetail && yao.physicalDetail.length > 50 ? '...' : ''));
                return;
            }
            parts.push('  ' + yao.position + '·' + (yao.bodyCoordinate || '') + '（' + (yao.lifeStage || '') + '）');
            if (yao.physicalDetail) parts.push('    物理细节：' + yao.physicalDetail);
            if (yao.spatialEvent) parts.push('    时空事件：' + yao.spatialEvent);
            if (yao.systemXin) parts.push('    心相显影：' + yao.systemXin);
            if (yao.systemXing) parts.push('    形相显影：' + yao.systemXing);
        });
    }

    // 象物锚点
    const obj = c.objectAnchors || data.objectAnchors;
    if (obj && (obj.nearBody || obj.farObject || obj.celestial || obj.geographic) && detailLevel === 'full') {
        parts.push('\n【象物锚点】');
        if (obj.nearBody) parts.push('  近取诸身：' + obj.nearBody);
        if (obj.farObject) parts.push('  远取诸物：' + obj.farObject);
        const cel = obj.celestial;
        if (cel && typeof cel === 'object' && cel.star) {
            const star = cel.star, bond = cel.bond || {};
            let txt = '命星' + star.name + '（' + star.alias + '）— ' + star.element + '行·' + star.hexagram + '卦·' + star.position + '方';
            if (bond.manifestation) txt += '；结缘显化：' + bond.manifestation;
            if (bond.strength != null) txt += '；羁绊强度' + Math.round(bond.strength * 100) + '%';
            parts.push('  天文气象（命星系统）：' + txt);
        } else if (cel) { parts.push('  天文气象：' + String(cel)); }
        if (obj.geographic) parts.push('  地理方位：' + obj.geographic);
    }

    // 观法
    const op = data.observationProtocol;
    if (op && detailLevel === 'full') {
        const hasOp = op.language?.sentencePattern || op.language?.punctuation || op.language?.metaphor || op.senses?.length || op.timeSense || op.narrativeRhythm || op.heatLeak?.point || op.coldShell?.point || op.oppositeAlert?.name;
        if (hasOp) {
            parts.push('\n【观法】');
            if (op.language?.sentencePattern) parts.push('  句式：' + op.language.sentencePattern);
            if (op.language?.punctuation) parts.push('  标点：' + op.language.punctuation);
            if (op.language?.metaphor) parts.push('  修辞：' + op.language.metaphor);
            if (op.senses?.length) parts.push('  感官：' + op.senses.join(' → '));
            if (op.timeSense) parts.push('  时间感：' + op.timeSense);
            if (op.narrativeRhythm) parts.push('  叙事节奏：' + op.narrativeRhythm);
            if (op.heatLeak?.point && op.heatLeak.point !== '无处泄露') parts.push('  热力泄露：' + op.heatLeak.point + ' · ' + (op.heatLeak.channel || '') + '（' + (op.heatLeak.trigger || '') + '）');
            if (op.coldShell?.point && op.coldShell.point !== '无') parts.push('  寒壳防御：' + op.coldShell.point + ' · ' + (op.coldShell.channel || '') + '（' + (op.coldShell.trigger || '') + '）');
            if (op.oppositeAlert?.name) parts.push('  错卦预警：' + op.oppositeAlert.name + ' · ' + (op.oppositeAlert.symptoms || []).join('、'));
        }
    }

    // 八字命盘
    const mp = data.mingPan;
    if (mp?.bazi) {
        const { year, month, day, hour } = mp.bazi;
        parts.push('\n【先天八字】' + (year.gan + year.zhi + ' ' + month.gan + month.zhi + ' ' + day.gan + day.zhi + ' ' + hour.gan + hour.zhi));
        if (mp.mingGong?.position) parts.push('命宫：' + mp.mingGong.position + ' (' + mp.mingGong.hexagram + ')');
        if (mp.qiYun?.direction) parts.push('起运：' + mp.qiYun.direction);
    }

    // 状态与粒度
    const relationship = data.relationship || {};
    const mood = relationship.mood || data.mood || '平静';
    parts.push('\n【状态】心情：' + mood);
    parts.push('\n【粒度】' + (detailLevel === 'full' ? '完全展开(~600t)' : detailLevel === 'medium' ? '适度压缩(~300t)' : '最小展开(~100t)'));

    return parts.join('\n');
};

// ==================== TD-FACTION-P2：势力下拉（必选+散修+自定义入口） ====================
// 契约：无「未设置」态（下拉恒有选中值）；首领改派走势力面板（编辑器内拒绝并回退）；
// 保存双写：factionId/factionRole（实体引用）+ core.worldConnection.faction 字符串（【所属】prompt 不破）

function _fcEdSelect() { return document.getElementById('charFactionSelect'); }

function _fcEdEsc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

/** 填充势力下拉选项（散修 + 势力列表 + 自定义入口） */
async function fcEdPopulateFactionSelect(selectedValue) {
    const sel = _fcEdSelect();
    if (!sel) return;
    const factions = (window.FactionUI && await window.FactionUI.ensureLoaded()) || [];
    let html = '<option value="__rogue">散修（无势力）</option>';
    for (const f of factions) html += `<option value="${_fcEdEsc(f._id)}">${_fcEdEsc(f.name)}</option>`;
    html += '<option value="__create">＋ 新建势力…</option>';
    sel.innerHTML = html;
    sel.value = selectedValue || '__rogue';
    if (sel.value !== (selectedValue || '__rogue')) sel.value = '__rogue';   // 选中项不存在时落散修（无「未设置」态）
}

/**
 * TD-FACTIONREL-RANK：填充谱系称号下拉（依所属势力 memberRoles·用名非ID·身份层坐标）
 * 称号在「坤·势力」面板谱系里定义·此处只选（不新建）——数组顺序即尊卑序（展示为 1.宗主 2.长老 …）
 * @param {string} factionId 所属势力 _id（__rogue/空 → 只有「无称号」）
 * @param {string} selectedTitle 回显的称号名
 */
function fcEdPopulateTitleSelect(factionId, selectedTitle) {
    const sel = document.getElementById('charFactionTitle');
    if (!sel) return;
    const titles = (factionId && factionId !== '__rogue' && window.FactionUI && typeof window.FactionUI.titlesOf === 'function')
        ? window.FactionUI.titlesOf(factionId) : [];
    let html = '<option value="">（无称号）</option>';
    titles.forEach((t, i) => {
        if (!t || !t.name) return;
        html += `<option value="${_fcEdEsc(t.name)}">${i + 1}. ${_fcEdEsc(t.name)}${t.meaning ? '（' + _fcEdEsc(t.meaning) + '）' : ''}</option>`;
    });
    sel.innerHTML = html;
    sel.value = selectedTitle || '';
    if (sel.value !== (selectedTitle || '')) sel.value = '';   // 称号已不存在（势力改了谱系）→ 落无称号
}

/** 从角色数据解析下拉应有值：factionId 实体优先 → legacy 字符串按名匹配 → 散修 */
function fcEdResolveSelectValue(char) {
    if (char.factionId) return String(char.factionId);
    const legacy = char.core?.worldConnection?.faction;
    if (legacy && legacy !== '无' && legacy !== '散修' && window.FactionUI) {
        const f = window.FactionUI.list().find(x => x.name === legacy);
        if (f) return String(f._id);
    }
    return '__rogue';
}

/** 读取下拉当前选择 → { factionId, factionRole, factionName } */
function fcEdReadSelection(char) {
    const sel = _fcEdSelect();
    const v = sel ? sel.value : '__rogue';
    if (v === '__rogue' || v === '__create' || !v) {
        return { factionId: null, factionRole: 'rogue', factionName: '散修' };
    }
    // 首领且势力未变 → 保持 leader；其余加入者 = member
    const keepLeader = char && char.factionRole === 'leader' && String(char.factionId) === String(v);
    return { factionId: v, factionRole: keepLeader ? 'leader' : 'member', factionName: window.FactionUI?.nameOf(v) || '' };
}

/** 下拉 change：__create 自定义入口 / 首领改派守卫 */
async function fcEdOnFactionChange(char) {
    const sel = _fcEdSelect();
    if (!sel) return;
    if (sel.value === '__create') {
        const name = (window.prompt('新势力名称：') || '').trim();
        if (!name) { sel.value = fcEdResolveSelectValue(char || {}); return; }
        const type = (window.prompt('势力类型（国家/宗门/城市/帮派，可空）：') || '').trim();
        try {
            const created = await window.FactionUI.quickCreate(name, type);
            await fcEdPopulateFactionSelect(String(created._id));
            if (typeof showToast === 'function') showToast(`势力「${name}」已创建并选中`, 'success');
        } catch (e) {
            window.alert(e.message || '新建势力失败');
            sel.value = fcEdResolveSelectValue(char || {});
        }
        return;
    }
    // 首领守卫：首领角色改派势力 → 拒绝并回退（首领位只走势力面板 ensureSingleLeader）
    if (char && char.factionRole === 'leader' && String(char.factionId) !== String(sel.value) && sel.value !== '__rogue'
        || char && char.factionRole === 'leader' && sel.value === '__rogue') {
        window.alert('该角色是现任首领。首领改派请先在「坤·势力」面板交接首领位，再调整归属。');
        sel.value = String(char.factionId);
    }
}

// ==================== TD-FACTION-P2 结束 ====================

window.generateCharacterPromptPreview = function() {
    const s = window.CharacterEditorState || {};
    const currentChar = (typeof getCurrentCharacters === 'function' ? getCurrentCharacters() : [])
        .find(c => c && (c._id === window.editingCharacterId || c.id === window.editingCharacterId));
    const data = {
        name: _trim('charName') || '未命名',
        core: {
            // BUG-2026-0720-V1-LEGACY-POLLUTION: V1 输入框已移除，core 只保留 worldConnection
            // TD-FACTION-P2：势力改下拉（charFaction 文本框已拆），预览从下拉读名
            worldConnection: { faction: (typeof fcEdReadSelection === 'function' ? fcEdReadSelection(null).factionName : ''), location: _trim('charLocation') }
        },
        examples: { style: _trim('charExampleStyle') || currentChar?.examples?.style || '' },
        congenital: {
            hexagram: {
                name: document.getElementById('v3HexagramNameDisplay')?.textContent || _trim('charHexagramName') || '',
                symbol: document.getElementById('v3HexagramDisplay')?.textContent || _trim('charHexagramSymbol') || ''
            },
            hexagramText: {
                original: _trim('charHexagramOriginal'),
                translation: _trim('charHexagramTranslation'),
                qiAnchor: _trim('charHexagramQiAnchor'),
                xinAnchor: _trim('charHexagramXinAnchor'),
                xingAnchor: _trim('charHexagramXingAnchor')
            },
            sixYao: s.currentSixYao || [],
            objectAnchors: s.currentObjectAnchors
        },
        observationProtocol: s.currentObservationProtocol,
        acquired: { detailLevel: { type: s.currentAcquiredDetailLevel || 'full' } },
        relationship: { mood: _val('charMood', '平静') }
    };
    const preview = window.buildCharacterPromptFromData(data);
    const previewEl = document.getElementById('charPromptPreview');
    if (previewEl) previewEl.textContent = preview || '请填写卦象信息生成预览...';
};

window.buildCharacterPrompt = function(data) {
    // BUG-2026-0720-V1-LEGACY-POLLUTION: V1 兼容路径已移除
    // 所有角色必须通过 V3 结构（core/visual/congenital）定义，不再支持 V1 顶层字段
    // 回归监控：如发现旧格式角色卡无法生成 prompt，需将其升级为 V3 结构
    return window.buildCharacterPromptFromData(data);
};

window.updateEmotionPreview = function(inputId, previewId) {
    const input = document.getElementById(inputId);
    const preview = document.getElementById(previewId);
    if (!input || !preview) return;
    const url = input.value.trim();
    const img = preview.querySelector('img');
    if (url && img) {
        img.src = url;
        img.onerror = function() { preview.style.display = 'none'; };
        img.onload = function() { preview.style.display = 'block'; };
    } else { preview.style.display = 'none'; }
};

const CharacterEditor = {
    _options: null,
    open(options) {
        options = options || {}; this._options = options;
        const container = options.container ? (typeof options.container === 'string' ? document.querySelector(options.container) : options.container) : null;
        if (container && typeof container.appendChild === 'function') {
            const overlay = document.getElementById('characterModalOverlay');
            if (overlay && overlay.parentNode !== container) container.appendChild(overlay);
        }
        if (typeof openCharacterModal === 'function') openCharacterModal(options.characterId || null);
    },
    close() {
        if (typeof closeCharacterModal === 'function') closeCharacterModal();
        if (this._options && typeof this._options.onClose === 'function') { try { this._options.onClose(); } catch (e) { console.warn('[CharacterEditor] onClose error:', e); } }
    },
    async save() { if (typeof saveCharacter === 'function') await saveCharacter(); },
    notifySave(characterData) {
        if (this._options && typeof this._options.onSave === 'function') { try { this._options.onSave(characterData); } catch (e) { console.warn('[CharacterEditor] onSave error:', e); } }
    }
};

const _originalCloseCharacterModal = window.closeCharacterModal;
window.closeCharacterModal = function() {
    _originalCloseCharacterModal && _originalCloseCharacterModal();
    if (window.CharacterEditor && typeof CharacterEditor._options?.onClose === 'function') { try { CharacterEditor._options.onClose(); } catch (e) { console.warn('[CharacterEditor] onClose error:', e); } }
};

const _originalSaveCharacter = window.saveCharacter;
window.saveCharacter = async function() {
    await _originalSaveCharacter();
    if (window.CharacterEditor && typeof CharacterEditor._options?.onSave === 'function') {
        const charId = window.editingCharacterId;
        const chars = getCurrentCharacters();
        const char = charId ? chars.find(c => c._id === charId || c.id === charId) : null;
        try { CharacterEditor._options.onSave(char); } catch (e) { console.warn('[CharacterEditor] onSave error:', e); }
    }
};

if (typeof window !== 'undefined') window.CharacterEditor = CharacterEditor;

// AIVOICE · 角色卡音色试听（读表单 voideId/voiceDesign → /api/voice/tts → 播放）
async function previewCharacterVoice() {
    const text = '我是大荒九丘的旅人。此身如寄，万水千山，听一声风吟，且行且看。';
    const voiceId = document.getElementById('charVoiceId')?.value || '';
    const voiceDesign = document.getElementById('charVoiceDesign')?.value?.trim() || '';
    const provider = document.getElementById('charVoiceProvider')?.value || 'mimo';
    const resultEl = document.getElementById('voicePreviewResult');
    if (resultEl) resultEl.textContent = '合成中...';
    try {
        if (!window.API) { if (resultEl) resultEl.textContent = '❌ API 未初始化'; return; }
        const data = await window.API.post('/voice/tts', { text, provider, voiceId, voiceDesign });
        const payload = data?.data;
        if (payload?.data) {
            const url = `data:audio/mpeg;base64,${payload.data}`;
            const audio = new Audio(url);
            audio.play();
            if (resultEl) resultEl.textContent = '✅ 已播放';
        } else {
            if (resultEl) resultEl.textContent = '❌ 合成失败:' + (payload?.reason || payload?.fallback || data?.message || '未知');
        }
    } catch (e) {
        if (resultEl) resultEl.textContent = '❌ 异常:' + (e.message || e);
    }
}

function bindCharacterModalEvents() {
    document.body.addEventListener('click', (e) => {
        if (e.target.closest('[data-modal-open="character"]') && typeof openCharacterModal === 'function') { openCharacterModal(); return; }
        if (e.target.closest('[data-modal-close="characterModal"]') && typeof closeCharacterModal === 'function') { closeCharacterModal(); return; }
        if (e.target.closest('[data-modal-action="saveCharacter"]') && typeof saveCharacter === 'function') saveCharacter();
    });
    const overlay = document.getElementById('characterModalOverlay');
    if (overlay) overlay.addEventListener('click', (e) => { if (e.target === overlay && typeof closeCharacterModal === 'function') closeCharacterModal(); });
}
bindCharacterModalEvents();

function bindCharacterEditorInternalEvents() {
    document.body.addEventListener('click', function(e) {
        const tabBtn = e.target.closest('[data-char-tab]');
        if (tabBtn) { switchCharTab(tabBtn.dataset.charTab); return; }

        const trigramEl = e.target.closest('[data-trigram-name]');
        if (trigramEl) {
            const name = trigramEl.dataset.trigramName, pos = trigramEl.dataset.trigramPosition;
            if (pos === 'upper') window._selectUpper(name);
            else if (pos === 'lower') window._selectLower(name);
            return;
        }

        const actionBtn = e.target.closest('[data-char-action]');
        if (actionBtn) {
            const action = actionBtn.dataset.charAction;
            const mods = window;
            switch (action) {
                case 'toggleCharPresetPrompt': mods.CharacterEditorAIDerive && mods.CharacterEditorAIDerive.toggleCharPresetPrompt(); break;
                case 'toggleAIDerive': mods.CharacterEditorAIDerive && mods.CharacterEditorAIDerive.toggleAIDerive(); break;
                case 'syncTrigrams': mods.CharacterEditorHexagram && mods.CharacterEditorHexagram.syncTrigrams(); break;
                case 'randomTrigrams': mods.CharacterEditorHexagram && mods.CharacterEditorHexagram.randomTrigrams(); break;
                case 'refreshHexagramFromServer': mods.CharacterEditorHexagram && mods.CharacterEditorHexagram.refreshHexagramFromServer(); break;
                case 'deriveSixYaoWithAI': mods.CharacterEditorAIDerive && mods.CharacterEditorAIDerive.deriveSixYaoWithAI(); break;
                case 'deriveMingPanFrontend': mods.CharacterEditorMingpan && mods.CharacterEditorMingpan.deriveMingPanFrontend(); break;
                case 'clearMingPan': mods.CharacterEditorMingpan && mods.CharacterEditorMingpan.clearMingPan(); break;
                case 'autoDeriveObservation': mods.CharacterEditorHexagram && mods.CharacterEditorHexagram.autoDeriveObservation(); break;
                case 'addLorebookEntry': mods.CharacterEditorLorebook && mods.CharacterEditorLorebook.addLorebookEntry(); break;
                case 'removeExampleDialogue':
                    var exIdx = parseInt(actionBtn.dataset.exampleIndex, 10);
                    if (!isNaN(exIdx) && mods.CharacterEditorLorebook) mods.CharacterEditorLorebook.removeExampleDialogue(exIdx);
                    break;
                case 'removeLorebookEntry':
                    var loreIdx = parseInt(actionBtn.dataset.loreIndex, 10);
                    if (!isNaN(loreIdx) && mods.CharacterEditorLorebook) mods.CharacterEditorLorebook.removeLorebookEntry(loreIdx);
                    break;
                case 'resetSixYao':
                    if (mods.CharacterEditorHexagram) { mods.CharacterEditorHexagram.initSixYao(); mods.CharacterEditorHexagram.renderSixYao(); mods.CharacterEditorHexagram.autoDeriveObservation(); }
                    break;
                case 'autoDeriveCelestial': mods.CharacterEditorCelestial && mods.CharacterEditorCelestial.autoDeriveCelestial(); break;
                case 'generateCharacterPromptPreview': generateCharacterPromptPreview(); break;
                case 'toggleEmotionCGsPanel':
                    var panel = document.getElementById('emotionCGsPanel');
                    if (panel) panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
                    break;
                case 'toggleVoicePanel':
                    var vpanel = document.getElementById('voicePanel');
                    if (vpanel) vpanel.style.display = vpanel.style.display === 'none' ? 'block' : 'none';
                    break;
                case 'previewCharacterVoice':
                    previewCharacterVoice();
                    break;
                default: console.warn('[Character V2] Unknown char action:', action);
            }
        }
    });

    function handleInput(target) {
        const ex = target.closest('[data-example-input]');
        if (ex && window.CharacterEditorLorebook) {
            const idx = parseInt(ex.dataset.exampleIndex, 10), field = ex.dataset.exampleField;
            if (!isNaN(idx) && field) window.CharacterEditorLorebook.updateExampleDialogue(idx, field, ex.value);
            return;
        }
        const yao = target.closest('[data-yao-input]');
        if (yao && window.CharacterEditorHexagram) {
            const idx = parseInt(yao.dataset.yaoIndex, 10), field = yao.dataset.yaoField;
            if (!isNaN(idx) && field) window.CharacterEditorHexagram.updateYao(idx, field, yao.value);
            return;
        }
        const objAnchor = target.closest('[data-object-anchor-field]');
        if (objAnchor && window.CharacterEditorCelestial) {
            const field = objAnchor.dataset.objectAnchorField;
            const anchors = window.CharacterEditorCelestial.currentObjectAnchors;
            anchors[field] = objAnchor.value;
            window.CharacterEditorCelestial.currentObjectAnchors = anchors;
            return;
        }
        const star = target.closest('[data-celestial-star-field]');
        if (star && window.CharacterEditorCelestial) { window.CharacterEditorCelestial.updateCelestialStar(star.dataset.celestialStarField, star.value); return; }
        const bond = target.closest('[data-celestial-bond-field]');
        if (bond && window.CharacterEditorCelestial) {
            const field = bond.dataset.celestialBondField;
            const value = field === 'strength' ? parseFloat(bond.value) : bond.value;
            window.CharacterEditorCelestial.updateCelestialBond(field, value);
            if (field === 'strength') { var label = document.getElementById('bondStrengthLabel'); if (label) label.textContent = value.toFixed(2); }
            return;
        }
        const resContainer = target.closest('[data-celestial-resonance-dim]');
        const resInput = target.closest('[data-celestial-resonance-field]');
        if (resContainer && resInput && window.CharacterEditorCelestial) {
            window.CharacterEditorCelestial.updateCelestialResonance(resContainer.dataset.celestialResonanceDim, resInput.dataset.celestialResonanceField, resInput.value);
            return;
        }
        const jup = target.closest('[data-celestial-jupiter-field]');
        if (jup && window.CharacterEditorCelestial) window.CharacterEditorCelestial.updateCelestialJupiter(jup.dataset.celestialJupiterField, jup.value);
    }

    document.body.addEventListener('change', function(e) {
        const changeEl = e.target.closest('[data-char-change]');
        if (changeEl) {
            const action = changeEl.dataset.charChange;
            if (action === 'updateLinkModeDisplay' && window.CharacterEditorLorebook) window.CharacterEditorLorebook.updateLinkModeDisplay();
            else if (action === 'onCharPresetChange' && window.CharacterEditorAIDerive) window.CharacterEditorAIDerive.onCharPresetChange();
        }
        const lore = e.target.closest('[data-lore-input]');
        if (lore && window.CharacterEditorLorebook) {
            const idx = parseInt(lore.dataset.loreIndex, 10), field = lore.dataset.loreField;
            if (!isNaN(idx) && field) window.CharacterEditorLorebook.updateLorebookEntry(idx, field, field === 'enabled' ? lore.checked : lore.value);
            return;
        }
        handleInput(e.target);
    });

    document.body.addEventListener('input', function(e) {
        const inputEl = e.target.closest('[data-emotion-input]');
        if (inputEl) {
            const inputId = inputEl.dataset.emotionInput, previewId = inputEl.dataset.emotionPreview;
            if (inputId && previewId) updateEmotionPreview(inputId, previewId);
            return;
        }
        handleInput(e.target);
    });
}
bindCharacterEditorInternalEvents();

window._v2EditorLoaded = true;
console.log('[Character V2] Editor extension loaded');
console.log('[Character V2] Initial characters count:', window.characters?.length || 0);
setTimeout(function(){ console.log('[Character V2] gameId after init:', window.gameId); }, 100);
