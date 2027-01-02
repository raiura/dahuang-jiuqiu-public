/**
 * VRC 层适配器 (Phase 3 · Batch A)
 *
 * 消费后端 vrcLayer.js 产出的结构化 VRC JSON，驱动主窗口 UI 渲染。
 *
 * 后端 VRC JSON 结构：
 * {
 *   vrc_version: "1.0",
 *   scene: { backdrop_cg, atmosphere: { tint, particle, lighting }, celestial_hint },
 *   characters: [{ id, name, slot, base_emotion, expression, ... }],
 *   dialogue_meta: { text_style, commands, ... }
 * }
 *
 * --- 去数值化 · 核心哲学 ---
 * 大荒九丘不使用 [FAVOR]/[TRUST] 数值控制指令。
 * VRC 层专注于视觉渲染（背景、粒子、色调、光照、角色站位/表情），
 * 关系变化由 Chronicle V2 叙事化记录 + 缘相标签承载。
 */

import { renderParticles, readQiConcentration } from './particle-background.js?v=91';
import { renderCharacters } from './renderer.js?v=91';
import { resolveBackdropCG } from './gallery-service.js?v=91';
import { setState, state } from './state.js?v=91';

// ─── 公开 API ─────────────────────────────────────────────

/**
 * 将后端 VRC JSON 注入到主窗口 UI。
 * 由 dialogue-service.js 在收到 AI 响应后调用。
 *
 * @param {Object} response - API 响应对象，需包含 response.vrc 字段
 */
export function ingestVRC(response) {
    if (!response || !response.vrc) return;

    const vrc = response.vrc;

    // P1 群像锚定：保存当前 VRC，供逐段推进时校准发言人
    setState({
        _vrcCurrent: vrc,
        _vrcSegmentIndex: -1
    });

    // 1. 场景层消费
    if (vrc.scene) {
        _applyBackdropCG(vrc.scene.backdrop_cg);
        _applyTint(vrc.scene.atmosphere?.tint);
        _applyParticle(vrc.scene.atmosphere?.particle);
        _applyLighting(vrc.scene.atmosphere?.lighting);
        _applyCelestialHint(vrc.scene.celestial_hint);
    }

    // 2. 角色层消费
    if (Array.isArray(vrc.characters)) {
        _applyCharacterStates(vrc.characters);
        // VRC 情绪更新后触发舞台重渲染，使角色 CG 随台词实时切换
        renderCharacters();
    }

    // 3. 对话元数据消费
    if (vrc.dialogue_meta) {
        _applyTextStyle(vrc.dialogue_meta.text_style);
    }

    console.log('[VRCAdapter] VRC 数据已消费:', {
        backdrop: vrc.scene?.backdrop_cg ? 'set' : 'none',
        tint: vrc.scene?.atmosphere?.tint ? 'applied' : 'none',
        particle: vrc.scene?.atmosphere?.particle || 'none',
        lighting: vrc.scene?.atmosphere?.lighting ? 'applied' : 'none',
        characters: vrc.characters?.length || 0,
        segments: vrc.dialogue_meta?.segments?.length || 0,
        textStyle: vrc.dialogue_meta?.text_style || 'default'
    });
}

/**
 * P1 群像锚定：获取当前 VRC 中指定段的发言人信息。
 * 返回 { speakerId, speakerName } 或 null，用于逐段推进时校准舞台聚焦。
 *
 * @param {number} index - 段落在 vrc.dialogue_meta.segments 中的索引
 */
export function getVRCSegmentSpeaker(index) {
    const vrc = state._vrcCurrent;
    const segments = vrc?.dialogue_meta?.segments;
    if (!Array.isArray(segments) || index < 0 || index >= segments.length) return null;
    const seg = segments[index];
    return {
        speakerId: seg.speakerId || null,
        speakerName: seg.speakerName || seg.speaker || '旁白'
    };
}

/**
 * P1 群像锚定：获取当前 VRC 的 segments 数组长度。
 */
export function getVRCSegmentCount() {
    return state._vrcCurrent?.dialogue_meta?.segments?.length || 0;
}

// ─── 场景层：背景 CG ─────────────────────────────────────

/**
 * 设置背景 CG 图片。
 * 后端 VRC 五层优先级推导出的 backdrop_cg 可能是：
 * - Picgo 图床 URL（直接使用）
 * - Gallery V2 匹配路径（预留：后续对接 gallery-service）
 * - null（使用 CSS 默认背景）
 */
function _applyBackdropCG(backdropCG) {
    const layer = document.getElementById('background-layer');
    if (!layer || !backdropCG) return;

    // 兼容对象型 backdrop_cg（如 { levelView, default, thumbnail }）与字符串 URL/key
    let cg = backdropCG;
    if (typeof cg === 'object') {
        cg = cg.levelView || cg.default || cg.thumbnail || (Array.isArray(cg.variants) ? cg.variants[0] : null);
    }
    if (!cg || typeof cg !== 'string') return;

    // 如果是完整 URL，直接设置
    if (cg.startsWith('http')) {
        layer.style.backgroundImage = `url(${cg})`;
        layer.style.backgroundSize = 'cover';
        layer.style.backgroundPosition = 'center';
        return;
    }

    // VRC 输出的是场景/卦象/天气 Key，通过 gallery-service 解析为 URL
    const resolvedUrl = resolveBackdropCG(cg);
    if (resolvedUrl) {
        layer.style.backgroundImage = `url(${resolvedUrl})`;
        layer.style.backgroundSize = 'cover';
        layer.style.backgroundPosition = 'center';
        console.log('[VRCAdapter] 背景 CG Key 已解析:', cg, '→', resolvedUrl);
        return;
    }

    // Key 无匹配时，fallback 到场景自带的 backgroundCG（state.currentScene 由主窗口初始化时加载）
    const sceneBg = state.currentScene?.backgroundCG;
    const sceneBgUrl = sceneBg?.levelView || sceneBg?.default || sceneBg?.thumbnail ||
        (Array.isArray(sceneBg?.variants) ? sceneBg.variants[0] : null);
    if (sceneBgUrl) {
        layer.style.backgroundImage = `url(${sceneBgUrl})`;
        layer.style.backgroundSize = 'cover';
        layer.style.backgroundPosition = 'center';
        console.log('[VRCAdapter] 背景 CG Key 无匹配，回退到场景背景:', cg, '→', sceneBgUrl);
        return;
    }

    // 兜底：暂存到 state 标记已收到 VRC 背景指令
    setState({ _vrcPendingBackdrop: cg });
    console.log('[VRCAdapter] 待解析背景 CG key（无 URL 映射）:', cg);
}

// ─── 场景层：特效开关辅助 ─────────────────────────────────

/**
 * 读取用户对某类场景交互特效的开关状态。
 * 默认值：色调偏移关闭，光照与粒子开启。
 *
 * @param {string} key - 'sceneTint' | 'sceneLighting' | 'sceneParticles'
 */
function _isSceneEffectEnabled(key) {
    const effects = state.uiSettings?.sceneEffects;
    if (!effects || typeof effects !== 'object') {
        // 无设置时按推荐默认值兜底
        return key !== 'sceneTint';
    }
    if (key === 'sceneTint') return effects.sceneTint === true;
    return effects[key] !== false;
}

// ─── 场景层：色调 ─────────────────────────────────────────

/**
 * 应用 VRC 色调偏移到背景层。
 * 后端根据时辰 + qiField 计算出 HSL 偏移量，
 * 此处通过 CSS filter 实现，不打乱原有背景色。
 *
 * @param {Object|null} tint - { hue: number, sat: number, light: number }
 */
function _applyTint(tint) {
    if (!_isSceneEffectEnabled('sceneTint')) {
        // 2026-07-08: 用户关闭背景色调偏移时，确保清除可能残留的 filter
        const layer = document.getElementById('background-layer');
        if (layer) layer.style.filter = 'none';
        return;
    }

    const layer = document.getElementById('background-layer');
    if (!layer || !tint) return;

    // 色调偏移用 hue-rotate，饱和度/明度用 saturate/brightness
    const hue = tint.hue || 0;
    const sat = 1 + (tint.sat || 0) / 100; // sat 偏移转为倍率
    const bright = 1 + (tint.light || 0) / 100;

    const filters = [];
    if (hue !== 0) filters.push(`hue-rotate(${hue}deg)`);
    if (sat !== 1) filters.push(`saturate(${sat})`);
    if (bright !== 1) filters.push(`brightness(${bright})`);

    layer.style.filter = filters.length > 0 ? filters.join(' ') : 'none';
}

// ─── 场景层：天气粒子 ────────────────────────────────────

/**
 * 根据 VRC 粒子类型触发天象粒子渲染。
 * 后端将 celestial.weather 映射为粒子类型码（rain/snow/fog/wind/storm等），
 * 此处直接透传给 particle-background 模块。
 *
 * @param {string|null} particleType - 粒子类型码，如 "snow", "rain", "storm"
 */
function _applyParticle(particleType) {
    if (!particleType) return;

    // 2026-07-08: 用户关闭天气粒子时直接跳过
    if (!_isSceneEffectEnabled('sceneParticles')) return;

    // 粒子模块支持：rain/rainy/raining/storm/snow/snowy
    // ★XIANGSHU-P1-D：只读档内真浓度；0 不得被 || 吞掉，unknown 不取 0.5。
    const qi = readQiConcentration(state.save?.data?.worldState);
    const temperature = state.save?.data?.worldState?.celestial?.layers?.day?.temperature || 20;

    renderParticles(particleType, qi.value, temperature);
}

// ─── 场景层：光照 ────────────────────────────────────────

// 后端会典49的既有契约是字符串标签；此处只把标签适配为既有暗化阴影，不改 API。
const LIGHTING_INTENSITY = Object.freeze({
    normal: 0,
    warm_sunlight: 0,
    harsh_noon: 0,
    dusk_glow: 0.2,
    ethereal_glow: 0.1,
    cold_moonlight: 0.4,
    dim_candle: 0.5
});

/**
 * 应用 VRC 光照覆盖。
 * 通过在 #background-layer 上叠加半透明渐变模拟时辰光照。
 * 后端根据时辰（子丑寅卯...） + qiField 推导光照参数。
 *
 * @param {Object|string|null} lighting - 权威字符串标签；兼容旧对象 { color, intensity, direction }
 *
 * TODO (Batch B): 精细化光照实现（使用 canvas 或 CSS gradient overlay）
 */
function _applyLighting(lighting) {
    if (!lighting) return;

    // 2026-07-08: 用户关闭环境光照时直接跳过
    if (!_isSceneEffectEnabled('sceneLighting')) {
        const layer = document.getElementById('background-layer');
        if (layer) layer.style.boxShadow = 'none';
        return;
    }

    const layer = document.getElementById('background-layer');
    if (!layer) return;

    let resolvedLighting = lighting;
    // P1-UI-CF-LIGHTING：反事实关掉这个字符串分支，真后端 cold_moonlight 锚必须转红。
    if (typeof lighting === 'string') {
        if (!Object.prototype.hasOwnProperty.call(LIGHTING_INTENSITY, lighting)) {
            layer.dataset.lighting = 'unknown';
            layer.style.boxShadow = 'none';
            return;
        }
        layer.dataset.lighting = lighting;
        resolvedLighting = { intensity: LIGHTING_INTENSITY[lighting] };
    } else {
        layer.dataset.lighting = 'custom';
    }

    // 简单实现：通过 box-shadow inset 模拟环境光
    const color = resolvedLighting.color || 'rgba(0,0,0,0)';
    const intensity = resolvedLighting.intensity ?? 0;
    const alpha = Math.min(intensity * 0.3, 0.5); // 限制最大不透明度

    layer.style.boxShadow = intensity > 0
        ? `inset 0 0 200px rgba(0,0,0,${alpha})`
        : 'none';
}

// ─── 场景层：天象提示 ────────────────────────────────────

/**
 * 显示天象提示在 HUD 区域。
 * 后端从 celestial_hint 字段输出时辰/天象描述文本。
 *
 * @param {string|null} hint - 天象提示文本
 */
function _applyCelestialHint(hint) {
    if (!hint) return;

    // 在 HUD 区域显示天象提示（如果存在 celestial-hint 元素）
    const hintEl = document.getElementById('celestial-hint');
    if (hintEl) {
        hintEl.textContent = hint;
        hintEl.style.opacity = '1';
        setTimeout(() => { hintEl.style.opacity = '0'; }, 4000);
    } else {
        // 临时：输出到 console，后续在 HUD 中增加该元素
        console.log('[VRCAdapter] 天象提示:', hint);
    }
}

// ─── 角色层：状态更新 ────────────────────────────────────

/**
 * 应用 VRC 角色状态（站位、表情、对话焦点）。
 * 将后端 VRC characters 数组映射到 stage-manager 的角色状态。
 *
 * @param {Array} characters - VRC 角色数组 [{ id, name, slot, base_emotion, expression, isFocus }]
 *
 * TODO (Batch C): 对接 stage-manager 的角色槽系统和聚焦机制
 *       当前实现：将 VRC 角色状态写入 state，供 renderer/stage-manager 读取。
 */
function _applyCharacterStates(characters) {
    if (!characters || characters.length === 0) return;

    const vrcCharMap = {};
    for (const vrcChar of characters) {
        const charId = vrcChar.id || vrcChar.characterId || vrcChar.name;
        vrcCharMap[charId] = {
            slot: vrcChar.slot || 'auto',
            emotion: vrcChar.base_emotion || 'calm',
            expression: vrcChar.expression || vrcChar.base_emotion || 'calm',
            // TD-20261231-CG-EMOTION-FE：透出后端既有 mood_intensity（0~1）供情绪纹缩放；缺失为 null
            moodIntensity: (typeof vrcChar.mood_intensity === 'number' && Number.isFinite(vrcChar.mood_intensity))
                ? vrcChar.mood_intensity
                : null,
            // FIX: 后端字段为 dialogue_focus，不是 isFocus
            dialogueFocus: vrcChar.dialogue_focus || false
        };
    }

    // 写入 state，供 renderCharacters / updateStageFocus 读取
    setState({ _vrcCharacterStates: vrcCharMap });
}

// ─── 对话层：文本样式 ────────────────────────────────────

/**
 * 应用 VRC 文本样式到对话层。
 * 后端根据对话语气/场景氛围输出 text_style 标签。
 *
 * @param {string|null} style - 文本样式标签："normal" | "whisper" | "shout" | "narrative"
 */
function _applyTextStyle(style) {
    if (!style) return;

    const layer = document.getElementById('dialogue-layer');
    if (!layer) return;

    // 清除旧样式
    layer.classList.remove('vrc-text-whisper', 'vrc-text-shout', 'vrc-text-narrative');

    // 应用新样式
    if (style !== 'normal') {
        layer.classList.add(`vrc-text-${style}`);
    }
}

// ══════════════════════════════════════════════════════════════════════════
// ★★C1.6（MASTER-20261019-MOVEFLOW-QMZ §8.5.3-②）· 移动辰珠 → VRC 形状（前端适配）
//
// 【做什么】把移动回包里的 `interactive.segments[].parts[]` **摊平**成一维段数组，
//   再造一个最小 `vrc` 形状（`{dialogue_meta:{segments:[…]}, characters:[…]}`）交给
//   **本文件现成的** `ingestVRC()` ⇒ 场景/角色/情绪/段锚定全部走对话珠那一套。
//
// 【为什么要在前端适配（而不是让后端产出 `vrc`）】
//   P1 普查三条读数（`TD-20261019-MOVE-QMZ-LOG §9.1`）：①移动回包**没有 `vrc` 键**
//   （`/open` `/advance` 都无，全仓无"为移动生成 VRC"的代码）；②`movementMeta.segments[].parts[]`
//   与 `dialogue_meta.segments[]` **三格同名同义**（speakerId/speakerName/text，仅旁白 `''` vs `null`）；
//   ③`state.dialogueQueue` 唯一写方是对话服务 ⇒ 两套数据本来就在。
//   ⇒ ★雷的分工定音「前端是展现的形态和体验，后端我们只要是链路通畅和正确」：
//     后端只保证"段 + speaker + emotion"正确，**vrc 形状是展现层的事**，由前端适配。
//   ★被放弃的方案：让后端新增 `interactive.vrc` —— 要动 4 处服务+路由、要重启、
//     而且等于把"渲染命令"再往内容层里塞一层（会典 49：VRC 是"最后一道工序"，
//     它消费的是**已经成形的段**，不是自己长在珠子模型里）。
//
// 【为什么复用 `ingestVRC`/`getVRCSegmentSpeaker` 而不是自己写一遍消费】
//   P1 陷阱 4：`''` → `null` 的归一**全压在 `getVRCSegmentSpeaker()` 的一行**
//   （`seg.speakerId || null`）。若自造 vrc 形状而绕开那个函数，旁白会被当成
//   "`speakerId:''` 的角色" ⇒ 旁白被念成角色语音 + 舞台聚焦到一个不存在的 id。
//   ⇒ 本函数只**造形状**（`speakerId` 原样保留 `''`），归一仍由那唯一一行做。
//
// 【两个不同的"段"要分清（本函数的两个职责，别混）】
//   · `dialogue_meta.segments` = **整条路**摊平后的全部段（顺序 = 息序 × 段序）⇒ 索引**稳定**，
//     队列里早先入队的段不会因为下一拍到来而指错发言人（P1 陷阱 3 的反面）。
//   · `characters[].base_emotion` = **要显示的那一段**的情绪 ⇒ 会典 65「表情 CG 随段切换」：
//     舞台 CG 读的是 `_vrcCharacterStates[charId].emotion`（一张表装不下两个情绪），
//     故显示某段之前用该段（`focusSegment`）重灌一次角色情绪。
// ══════════════════════════════════════════════════════════════════════════
// ==VRC_MOVEMENT_BEGIN==

/** 旁白的**唯一**写法（与后端 `NARRATION_SPEAKER`、前端 `voice-service` 同词；三处同词是契约） */
const MOVEMENT_NARRATION_SPEAKER = '旁白';
/** 角色情绪缺省（会典 65 §二 八键之一，★不新增第 9 种） */
const MOVEMENT_EMOTION_DEFAULT = 'calm';

/**
 * ★一息 → N 段（**与 `movement-layer.js` 的 `movementPartList` 同口径**）。
 *
 * 做什么：新珠直接返回 `parts`；旧珠（无 parts）把整息 `text` 当**一段**（旁白）。
 * 为什么这里要再来一份：本文件不能 import `movement-layer.js`（它会 import 对话服务，
 *   而对话服务 import 本文件 ⇒ **成环**）；而摊平又必须在造 VRC 的一侧完成。
 * ★**防漂移的手段不是"记得同改"，是锚**：`tests/movement-vrc-ingest-anchors.test.js`
 *   的 V7c 拿同一个 seg 同时跑两份实现，逐格比对（不等 ⇒ 红）。
 * ★被放弃的方案：把摊平挪进 movement-layer 再由它传给本函数 —— 那 VRC 形状就由
 *   "会写 DOM 的层"来组装，接缝会跑到错的一侧（VRC 适配器只管形状，不管业务）。
 */
function movementSegmentPartList(seg) {
    if (typeof seg === 'string') {
        return seg ? [{ speakerId: '', speakerName: '', emotion: '', text: seg }] : [];
    }
    if (!seg || typeof seg !== 'object') return [];
    if (Array.isArray(seg.parts) && seg.parts.length) return seg.parts;
    if (typeof seg.text !== 'string' || !seg.text) return [];
    return [{
        speakerId: seg.speakerId || '',
        speakerName: seg.speakerName || '',
        emotion: seg.emotion || '',
        text: seg.text
    }];
}

/**
 * 摊平整条路的段（**纯函数**·不碰 state）——`[{speakerId,speakerName,emotion,text,segOrdinal,partIndex,index}]`
 *
 * `index` = 在摊平数组里的**全局下标**：它同时是 `dialogue_meta.segments` 的下标与
 *   `displayDialogueItem(item, …, segmentIndex)` 的 `segmentIndex` ⇒ 一个数两种用途，不会对不上。
 * `segOrdinal` = 属于 `segments[]` 的第几息（入队时用它判"这一息是不是审计"）。
 * 文本为空的段**丢弃**（与 `movementPartList` + 前端不显示空段同口径），但**下标照常推进前不算空段**——
 *   空段根本不进 flat，故不会占 `index`（与 `_segmentSpeakerShape` 的 `.filter(p=>p.text)` 一致）。
 */
function flattenMovementVRC(inter) {
    const segments = Array.isArray(inter && inter.segments) ? inter.segments : [];
    const flat = [];
    segments.forEach((seg, segOrdinal) => {
        const parts = movementSegmentPartList(seg);
        parts.forEach((part, partIndex) => {
            const p = part && typeof part === 'object' ? part : {};
            const text = typeof p.text === 'string' ? p.text : '';
            if (!text) return;
            flat.push({
                // ★原样保留空串（`''` = 旁白/未知）—— 归一交给 `getVRCSegmentSpeaker()` 那一行
                speakerId: p.speakerId ? String(p.speakerId) : '',
                speakerName: p.speakerName ? String(p.speakerName) : MOVEMENT_NARRATION_SPEAKER,
                // ★空情绪**不猜**：留空串，渲染侧按"角色默认情绪"兜底（会典 65 六.2）
                emotion: p.emotion ? String(p.emotion) : '',
                text,
                segOrdinal,
                partIndex,
                index: flat.length
            });
        });
    });
    return flat;
}

/**
 * 本段涉及的角色（`characters[]` 的**唯一**组装处）
 *
 * 做什么：按 `speakerId` 去重，一角色一格 `{id,name,slot,base_emotion,expression,dialogue_focus}`。
 * 为什么旁白不进：旁白没有角色 CG（`getEmotionCGUrl` 会给 null）⇒ 塞进去只会让
 *   `renderCharacters()` 多建一个空槽（P1 陷阱 2 的"逐段重建舞台"会被放大）。
 *
 * 【★取数口径 = "**截至本段**为止的最新情绪"（as of now），不是"只看本段"】
 *   为什么：舞台表情 CG 读的是一张 `_vrcCharacterStates` 表（一角色一格）。若只塞**本段**的角色，
 *     那些"这一段没说话"的同行者就会从表里消失 ⇒ `loadGalleryCGs` 回落到 `char.emotion`（恒 ''）⇒
 *     `calm` ⇒ ★玩家会看到她**莫名变回平静**（实测踩到：下一拍的段里只有银蕊，轩镜霓裳被刷回 calm）。
 *   ⇒ 取"息序 ≤ 本段"的全部角色，**后出现的段覆盖先出现的**（同一角色以最近一次登场为准）：
 *     · 还没登场的角色**不塞**（不预告未来情绪）；
 *     · 已登场但本段没说话的，保留**她上一次**的情绪（不闪回 calm）。
 *   ★被放弃的方案：整条路一把梭（取每个角色最后一次登场）——那会把"第 9 息才有的情绪"
 *     提前贴到第 2 息的立绘上（时序错位，比闪回 calm 更糟）。
 *
 * @param {Array} segments 整条路的段（`interactive.segments[]`）
 * @param {number} upToOrdinal 本段在 `segments[]` 里的下标（含）
 */
function movementVRCCharacters(segments, upToOrdinal) {
    const list = Array.isArray(segments) ? segments : [];
    const upTo = Number.isFinite(Number(upToOrdinal)) ? Number(upToOrdinal) : list.length - 1;
    const byId = new Map();
    list.forEach((seg, ordinal) => {
        if (ordinal > upTo) return;                       // ★不预告未来段的情绪
        movementSegmentPartList(seg).forEach((p) => {
            const id = p && p.speakerId ? String(p.speakerId) : '';
            if (!id) return;                              // 旁白/未知 ⇒ 不是角色
            const emotion = p.emotion ? String(p.emotion) : MOVEMENT_EMOTION_DEFAULT;
            // 后出现的段覆盖前面的 ⇒ "截至此刻"的最新情绪
            byId.set(id, {
                id,
                name: p.speakerName || '',
                slot: 'auto',
                base_emotion: emotion,
                expression: emotion,
                dialogue_focus: false
            });
        });
    });
    return Array.from(byId.values());
}

/**
 * ★把移动的一拍适配成 VRC 并灌进对话珠的消费链。
 *
 * @param {Object} inter 移动回包里的 `interactive`（`{segments[],segment,…}`）；
 *                      `/open` 传 `data.interactive`，`/advance` 传 `data.bead`
 * @param {Object|null} [focusSegment] 本段（要显示的那一息）——用来重灌角色情绪；
 *                      缺省 ⇒ 取最后一息（"刚到的这一拍"的 AI 回应）
 * @returns {Array} 摊平后的段数组（**入队方**据此算"哪几条是新的 + 全局下标"）
 */
export function ingestMovementVRC(inter, focusSegment = null) {
    const flat = flattenMovementVRC(inter);
    const segments = Array.isArray(inter && inter.segments) ? inter.segments : [];
    const focus = (focusSegment && typeof focusSegment === 'object')
        ? focusSegment
        : (segments.length ? segments[segments.length - 1] : null);
    // ★本段在息序里的下标（找不到 ⇒ 当最后一息）：决定"角色情绪取到哪一段为止"
    const focusOrdinal = focus ? segments.indexOf(focus) : -1;
    // ★只造两格：`scene`（背景/粒子/天光）**不造** —— 移动的背景由场景系统给，
    //   VRC 这里多给一份就是第二个背景权威（会典 49 §1.3"与 CG 系统"）。
    ingestVRC({
        vrc: {
            dialogue_meta: { segments: flat },
            characters: movementVRCCharacters(segments, focusOrdinal < 0 ? segments.length - 1 : focusOrdinal)
        }
    });
    return flat;
}

// ==VRC_MOVEMENT_END==

// ─── 兼容保留：旧版命令接口 ──────────────────────────────

/**
 * 【已废弃】处理单条 VRC 命令（旧版命令数组模式）。
 * 保留以兼容旧代码路径，实际消费应使用 ingestVRC()。
 *
 * @deprecated 自 Phase 3 Batch A (2026-07-06) 起废弃
 */
export function handleVRCCommand(cmd) {
    console.warn('[VRCAdapter] handleVRCCommand 已废弃，请使用 ingestVRC(response)', cmd);
}
