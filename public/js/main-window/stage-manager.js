/**
 * 舞台状态机
 * 管理角色在舞台上的生命周期：hidden → entering → idle → focused → exiting → hidden
 *
 * 职责边界：
 * - 只操作 #character-layer 内的 DOM 节点
 * - 不负责数据 normalize（由 renderer.js 提供）
 * - 不负责位置计算（由 stage-layout.js 提供）
 */

import { PLACEHOLDER_AVATAR } from './config.js?v=91';
// DESIGN-20260922-TOUCHMOOD 批1（锚 C）：心境徽记与对话情绪标签**共用**情绪「唯一出处」，勿再造第二套回退
import { resolveVisibleEmotion } from './emotion-source.js?v=91';
// TD-20270101-CG-EMOTION-SINGLE：头顶心境徽记图标（单枚；左上角情绪纹已按 2027-01-01 定音下线）
import { buildMoodBadgeIconMarkup } from './emotion-stripe.js?v=91';
// DESIGN-20260922-TOUCHMOOD §十三/§十五：假骨骼六爻**横向分带**（触碰）——与心境徽记同属「按需读数」面
import { TOUCH_POINTS, hitTestTouchBand, buildTouchText, evidenceForYao, summarizeEvidence } from './touch-points.js?v=91';

// ═══ DESIGN-20260922-TOUCHMOOD · 触碰侦察（埋点 · 雷 2026-09-22「做好埋点」）═══
// 照 `renderer.js` 的 `logCGEvent` 先例：**console 针 + localStorage 账本**（双手 · 防回归）。
// ★针名固定 `[触碰-侦察][type]` ⇒ 浏览器控制台可直接 grep；账本上限 200 条。
// ★查看：console `__dumpTouchJournal()`；清空：`__clearTouchJournal()`。
// ★记录字段：charId / charName / yao / body / channel / **hasEvidence** / evidenceLen
//   —— `hasEvidence=false` 即"该爻物证缺失 ⇒ 已降级（未编造）"的**可核读数**。
const TOUCH_JOURNAL_KEY = 'dhjq_touch_journal';
const TOUCH_JOURNAL_MAX = 200;
function logTouchEvent(type, data) {
    const entry = { ts: Date.now(), type, ...(data || {}) };
    console.log(`[触碰-侦察][${type}]`, JSON.stringify(entry));
    try {
        const raw = localStorage.getItem(TOUCH_JOURNAL_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        arr.push(entry);
        localStorage.setItem(TOUCH_JOURNAL_KEY, JSON.stringify(arr.slice(-TOUCH_JOURNAL_MAX)));
    } catch (e) { /* 埋点静默：不得因记账失败影响交互 */ }
}
window.__dumpTouchJournal = () => {
    try {
        const arr = JSON.parse(localStorage.getItem(TOUCH_JOURNAL_KEY) || '[]');
        console.table(arr);
        return arr;
    } catch (e) { return []; }
};
window.__clearTouchJournal = () => { try { localStorage.removeItem(TOUCH_JOURNAL_KEY); } catch (e) {} };

export const StageState = {
    HIDDEN: 'hidden',
    ENTERING: 'entering',
    IDLE: 'idle',
    FOCUSED: 'focused',
    EXITING: 'exiting'
};

const DEFAULT_OPTIONS = {
    enterDuration: 500,      // ms
    exitDuration: 400,       // ms
    moveDuration: 500,       // ms
    focusScale: 1.08,        // 聚焦时放大倍数
    focusIntensity: 7,       // 1-10
    suppressAuraOnFocus: true,
    enableAnimations: true
};

const AURA_CLASSES = {
    friend: 'aura-friend',
    neutral: 'aura-neutral',
    hostile: 'aura-hostile'
};

export class StageManager {
    constructor(containerEl, options = {}) {
        this.container = containerEl;
        this.options = { ...DEFAULT_OPTIONS, ...options };
        this.slots = new Map(); // characterId → { el, state, character, position }
        this.speakerId = null;
        // 2026-07-09: 版本戳，clearAll 后递增；旧 updateStage 分支若检查到版本过期则忽略，
        // 防止 loadInitialSave 的异步 exit/enter 动画在 loadUserPreferences 清空舞台后覆盖新位置。
        this._generation = 0;
        this._applyOffset();
    }

    /**
     * 更新舞台配置（由设置面板调用）
     */
    updateOptions(options = {}) {
        this.options = { ...this.options, ...options };
        this._applyOffset();
        // 如果当前有聚焦，重新应用以更新强度/辉光
        if (this.speakerId && this.slots.has(this.speakerId)) {
            this.focus(this.speakerId);
        }
    }

    _applyOffset() {
        const { offsetX = 0, offsetY = 0 } = this.options;
        this.container.style.transform = `translate(${offsetX}px, ${offsetY}px)`;
    }

    /**
     * 角色登场
     */
    async enter(character, position, transition = 'fade') {
        const id = character.id;
        const existing = this.slots.get(id);
        const generation = this._generation;
        // DEBUG 2026-07-09
        console.log('[StageManager] enter start:', id, 'position.scale:', position?.scale, 'existingState:', existing?.state, 'generation:', generation, 'time:', performance.now());

        if (existing && existing.state !== StageState.EXITING) {
            // 已在台上（或正在进场），移动到目标位置
            if (existing.generation !== generation) {
                console.log('[StageManager] enter -> skip stale existing:', id, 'existingGen:', existing.generation, 'currentGen:', generation);
                return;
            }
            console.log('[StageManager] enter -> move:', id);
            return this.move(id, position);
        }

        // 如果正在退场，先强制结束退场并复用 DOM
        if (existing && existing.state === StageState.EXITING) {
            if (existing.generation !== generation) {
                console.log('[StageManager] enter stale exiting slot ignored:', id, 'existingGen:', existing.generation, 'currentGen:', generation);
                return;
            }
            existing.el.classList.remove('stage-exiting');
        }

        const el = existing ? existing.el : this._createSlot(character);
        if (!existing) {
            this.container.appendChild(el);
        }

        // 设置初始位置
        this._applyPosition(el, position);

        const slot = {
            el,
            state: StageState.ENTERING,
            character,
            position: { ...position },
            generation
        };
        this.slots.set(id, slot);

        if (this.options.enableAnimations) {
            el.classList.add('stage-entering');
            el.classList.remove('stage-idle', 'stage-exiting', 'stage-focused', 'stage-dimmed');
            await this._waitAnim(this.options.enterDuration);
        } else {
            el.classList.remove('stage-idle', 'stage-exiting', 'stage-focused', 'stage-dimmed');
        }

        if (this.slots.get(id) === slot && slot.generation === this._generation) {
            el.classList.remove('stage-entering');
            el.classList.add('stage-idle');
            slot.state = StageState.IDLE;
            // 2026-07-09: 动画结束后重新应用当前位置，防止 forwards 保留了旧的 CSS 变量值
            console.log('[StageManager] enter anim done:', id, 'slot.position.scale:', slot.position.scale, 'generation:', slot.generation, 'time:', performance.now());
            this._applyPosition(el, slot.position);
        } else {
            console.log('[StageManager] enter anim stale, skip re-apply:', id, 'slotGen:', slot.generation, 'currentGen:', this._generation, 'time:', performance.now());
        }

        return slot;
    }

    /**
     * 角色退场
     */
    async exit(characterId, transition = 'fade') {
        const slot = this.slots.get(characterId);
        if (!slot || slot.state === StageState.EXITING) return;
        if (slot.generation !== this._generation) {
            console.log('[StageManager] exit stale slot ignored:', characterId, 'slotGen:', slot.generation, 'currentGen:', this._generation);
            return;
        }

        slot.state = StageState.EXITING;
        slot.el.classList.remove('stage-idle', 'stage-focused', 'stage-dimmed', 'stage-entering');

        if (this.options.enableAnimations) {
            slot.el.classList.add('stage-exiting');
            await this._waitAnim(this.options.exitDuration);
        } else {
            slot.el.style.opacity = '0';
        }

        // 只有 slot 仍属于该角色且版本未过期时才移除（防止快速 show/hide/show 或 clearAll 后旧动画误删）
        if (this.slots.get(characterId) === slot && slot.generation === this._generation) {
            slot.el.remove();
            this.slots.delete(characterId);
        } else {
            console.log('[StageManager] exit cleanup stale, skip:', characterId, 'slotGen:', slot.generation, 'currentGen:', this._generation);
        }

        if (this.speakerId === characterId) {
            this.speakerId = null;
        }
    }

    /**
     * 角色移动到目标位置
     */
    async move(characterId, newPosition) {
        const slot = this.slots.get(characterId);
        // DEBUG 2026-07-09
        console.log('[StageManager] move start:', characterId, 'newPosition.scale:', newPosition?.scale, 'oldSlot.scale:', slot?.position?.scale, 'state:', slot?.state, 'generation:', this._generation, 'time:', performance.now());
        if (!slot || slot.state === StageState.EXITING) {
            console.log('[StageManager] move abort:', characterId, 'reason:', !slot ? 'no-slot' : 'exiting');
            return;
        }
        if (slot.generation !== this._generation) {
            console.log('[StageManager] move stale slot ignored:', characterId, 'slotGen:', slot.generation, 'currentGen:', this._generation);
            return;
        }

        slot.position = { ...newPosition };
        // DEBUG 2026-07-09
        console.log('[StageManager] move apply:', characterId, 'newPosition.scale:', newPosition.scale, 'el transform before:', slot.el.style.transform);
        this._applyPosition(slot.el, newPosition);
        console.log('[StageManager] move applied:', characterId, 'el transform after:', slot.el.style.transform);

        // 如果当前正在聚焦该角色，重新触发聚焦以应用 1.08× 放大
        if (this.speakerId === characterId) {
            this.focus(characterId);
        }
    }

    /**
     * 聚焦某角色（发言者高亮）
     */
    focus(characterId, options = {}) {
        const opts = { ...this.options, ...options };
        this.speakerId = characterId;

        const intensity = Math.max(1, Math.min(10, opts.focusIntensity));
        const dimOpacity = Math.max(0.1, 0.8 - intensity * 0.065).toFixed(2);
        const dimGray = Math.min(1.0, intensity * 0.1).toFixed(2);
        const glowRadius = Math.round(14 + intensity * 2.6);

        this.slots.forEach((slot, id) => {
            const el = slot.el;
            el.classList.remove('stage-focused', 'stage-dimmed');
            el.style.opacity = '';
            el.style.filter = '';

            // 清除内联辉光（filter 已取代 box-shadow）
            const figure = el.querySelector('.character-figure');
            if (figure) {
                figure.style.filter = '';
            }

            if (id === characterId) {
                el.classList.add('stage-focused');
                el.style.zIndex = '20';
                const baseScale = slot.position?.scale || 1;
                el.style.transform = this._buildTransform(baseScale * opts.focusScale);

                if (figure) {
                    // 聚焦时是否压制缘相光晕
                    if (opts.suppressAuraOnFocus) {
                        figure.classList.remove('aura-friend', 'aura-neutral', 'aura-hostile');
                    }
                    // [PROTOTYPE-v2.0] 聚焦辉光改用 filter drop-shadow
                    figure.style.filter = `drop-shadow(0 0 ${glowRadius}px rgba(212, 165, 116, 0.7))`;
                }
            } else {
                el.classList.add('stage-dimmed');
                el.style.opacity = dimOpacity;
                el.style.filter = `grayscale(${dimGray})`;
                el.style.zIndex = String(slot.position?.zIndex || 1);
                const baseScale = slot.position?.scale || 1;
                el.style.transform = this._buildTransform(baseScale);
            }
        });
    }

    /**
     * 清除聚焦状态
     */
    clearFocus() {
        this.speakerId = null;
        this.slots.forEach(slot => {
            const el = slot.el;
            el.classList.remove('stage-focused', 'stage-dimmed');
            el.style.opacity = '';
            el.style.filter = '';
            el.style.zIndex = String(slot.position?.zIndex || 1);

            const figure = el.querySelector('.character-figure');
            if (figure) {
                figure.style.filter = '';  // [PROTOTYPE-v2.0] 清除 filter 辉光
                // 恢复缘相光晕
                figure.classList.remove('aura-friend', 'aura-neutral', 'aura-hostile');
                const auraClass = this._getAuraClass(slot.character?.yuanxiang ?? slot.character?.resonance ?? 0.5);
                figure.classList.add(auraClass);
            }

            const baseScale = slot.position?.scale || 1;
            el.style.transform = this._buildTransform(baseScale);
        });
    }

    /**
     * 批量更新舞台：diff 当前 slots 与目标角色列表
     */
    async updateStage(characters, positions, options = {}) {
        // DEBUG 2026-07-09
        const callGeneration = this._generation;
        console.log('[StageManager] updateStage start time:', performance.now(), 'slotCount:', this.slots.size, 'generation:', callGeneration);
        const positionMap = new Map(positions.map(p => [p.id, p]));
        const targetIds = new Set(characters.map(c => c.id));
        const currentIds = new Set(this.slots.keys());

        const toExit = [...currentIds].filter(id => !targetIds.has(id));
        const toEnter = characters.filter(c => !currentIds.has(c.id));
        const toMove = characters.filter(c => {
            const slot = this.slots.get(c.id);
            const pos = positionMap.get(c.id);
            if (!slot || !pos || slot.state === StageState.EXITING) return false;
            const dx = Math.abs((slot.position?.x || 0) - pos.x);
            const dScale = Math.abs((slot.position?.scale || 1) - (pos.scale || 1));
            // 位置或缩放任一变化都触发移动更新（修复镜头推近/拉远后 scale 不生效）
            return dx > 0.5 || dScale > 0.001;
        });

        // DEBUG 2026-07-09
        console.log('[StageManager] updateStage diff:', {
            time: performance.now(),
            generation: callGeneration,
            currentIds: [...currentIds],
            targetIds: [...targetIds],
            toExit: toExit.length,
            toEnter: toEnter.length,
            toMove: toMove.map(c => ({ id: c.id, oldScale: this.slots.get(c.id)?.position?.scale, newScale: positionMap.get(c.id)?.scale }))
        });

        // 应用最新舞台配置
        if (Object.keys(options).length > 0) {
            this.updateOptions(options);
        }

        // 1. 并行退场
        await Promise.all(toExit.map(id => this.exit(id)));
        if (callGeneration !== this._generation) {
            console.log('[StageManager] updateStage stale after exit, abort:', callGeneration, '->', this._generation, 'time:', performance.now());
            return;
        }

        // 2. 并行登场
        await Promise.all(toEnter.map(c => {
            const pos = positionMap.get(c.id);
            return this.enter(c, pos || { x: 50, scale: 1, zIndex: 1 });
        }));
        if (callGeneration !== this._generation) {
            console.log('[StageManager] updateStage stale after enter, abort:', callGeneration, '->', this._generation, 'time:', performance.now());
            return;
        }

        // 3. 批量移动
        await Promise.all(toMove.map(c => {
            const pos = positionMap.get(c.id);
            return this.move(c.id, pos);
        }));

        console.log('[StageManager] updateStage end time:', performance.now(), 'slotCount:', this.slots.size, 'generation:', this._generation);
    }

    /**
     * 清空舞台
     */
    async clearAll() {
        this._generation++;
        console.log('[StageManager] clearAll generation bumped to:', this._generation, 'time:', performance.now());
        const ids = [...this.slots.keys()];
        // 不等待退场动画，直接移除，避免场景切换时动画队列堆积
        for (const id of ids) {
            const slot = this.slots.get(id);
            if (slot) {
                slot.el.remove();
                this.slots.delete(id);
            }
        }
        this.speakerId = null;
    }

    /**
     * 获取当前在舞台上（非退场中）的角色
     */
    getCharacters() {
        const result = [];
        this.slots.forEach((slot, id) => {
            if (slot.state !== StageState.EXITING) {
                result.push({ id, character: slot.character, position: slot.position });
            }
        });
        return result;
    }

    // ==================== 内部方法 ====================

    _resolveInitialCG(character) {
        // TD-20261231-CG-EMOTION-FE：首图优先取 VRC 动态情绪（renderer.normalizeCharacter 透出的 vrcEmotion），
        // 缺省再回落既有 character.emotion；消掉重渲染建槽时先闪 calm 的问题。
        const initialEmotion = character.vrcEmotion || character.emotion || '';
        // 优先使用 visual.emotionCGs 高清情绪 CG（生产库角色数据存储在 visual 下）
        const visualCGs = character.visual?.emotionCGs;
        if (visualCGs && typeof visualCGs === 'object') {
            const key = this._mapEmotionToKey(initialEmotion);
            const cg = visualCGs[key] || visualCGs.calm || visualCGs[Object.keys(visualCGs)[0]];
            if (cg) return cg;
        }
        // 兼容旧数据：顶层 emotionCGs
        const emotionCGs = character.emotionCGs;
        if (emotionCGs && typeof emotionCGs === 'object') {
            const key = this._mapEmotionToKey(initialEmotion);
            const cg = emotionCGs[key] || emotionCGs.calm || emotionCGs[Object.keys(emotionCGs)[0]];
            if (cg) return cg;
        }
        // 优先 visual.avatar 高清原图；避免使用 settings 生成的 .th.png 缩略图
        return character.visual?.avatar || character.avatar || character.portrait || PLACEHOLDER_AVATAR;
    }

    _mapEmotionToKey(emotion = '') {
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

    _createSlot(character) {
        const el = document.createElement('div');
        el.className = 'character-slot';
        el.dataset.id = character.id;

        // 心境徽记（DESIGN-20260922-TOUCHMOOD 批1 · 锚 C）
        // ★旧判据（`.emotion-icon` 要求 `emotion` 以 emoji 开头）**恒不中**，但真因不是「judge 太严」：
        //   `main.js:217` 的 `c.emotion` **无上游**（`routes/characters.js` 零 emotion 字段）⇒ 恒 `''`，判据从未被触发。
        //   ⇒ 修法是**把值喂进来**（`renderer.normalizeCharacter` 透出 `vrcEmotion`）+ 走**唯一出处**解析，
        //     而**不是**放宽判据（设计稿 §9.4 修正 11）。
        // ★口径：只读 VRC 八键情绪，**不读 `mood`**——后者全仓无运行时写口，恒为「平静」的死值（设计稿 §2.1）。
        const moodKey = this._moodKeyFor(character.vrcEmotion);
        const emotionHtml = `<div class="emotion-icon emotion-mood-tag" data-emotion="${moodKey}" title="她的心境（最近一次可见）">${buildMoodBadgeIconMarkup(moodKey)}</div>`;

        // 缘相光晕
        const auraClass = this._getAuraClass(character.yuanxiang ?? character.resonance ?? 0.5);
        const elementClass = this._getElementClass(character.element);

        // 卦象角标
        const hexName = character.hexagram || '未卜';
        const hexFirstChar = hexName.charAt(0);
        const trigrams = character.trigrams || '';

        // 缘相点
        const resonance = character.resonance ?? 2;
        const dots = [1, 2, 3].map(i =>
            `<div class="resonance-dot ${i <= Math.min(resonance, 3) ? 'active' : ''}"></div>`
        ).join('');

        const avatar = this._resolveInitialCG(character);

        // ★手势全图（雷 2026-09-22 定音 · 设计稿 §十三）：**身体六点位 = 触碰** ／ **名字标签·徽记 = 聚焦切换**。
        //   `click → focus` 与 `dblclick → focus` **均已退役**；同批同步两处依赖它们的 Playwright：
        //   `tests/main-window-stage.spec.js` / `tests/main-window-visual-stage.spec.js`（改为点名字标签）。
        //   ★聚焦视觉本身（发言者高亮/他人降暗）**保留**——那由 `updateStageFocus` 自动链驱动，不是鸡肋。
        const touchPointsHtml = TOUCH_POINTS.map((p, i) =>
            `<div class="character-touchpoint" data-touch-idx="${i}" data-yao="${p.yao}" data-body="${p.bodyCoordinate}"` +
            ` title="${p.bodyCoordinate}·${p.channel}" style="top:${(p.y * 100).toFixed(2)}%;"></div>`
        ).join('');

        // ★假骨骼六爻**横向分带**（DESIGN-20260922-TOUCHMOOD §十五 · Playwright 实测修正）：
        //   · 旧版「六个小圆点 + 半径 0.07」⇒ 实测触达面只有正中 **±38px 窄柱**（点肩/手臂全无反应）；
        //   · 旧版判定挂在 `.character-figure`（**45vw 大矩形**）上 ⇒ 相邻矩形重叠 **61px** ⇒ 被邻居「吞」成死区；
        //   ⇒ 现改：大矩形 `pointer-events:none`，判定挂**居中身体带**（宽 55%/max 18vw < 相邻中心距），
        //     带内**按 y 就近归爻**（全高无死区）⇒ 她的**整个身宽**都能点。
        // ★★说明写在这里而**不写进模板字符串**（2026-09-22 实事故）：模板内 HTML 注释若含**反引号**，
        //   会**提前闭合模板字符串** ⇒ 本文件语法错误 ⇒ main-window 模块图整体崩 ⇒ 主窗口舞台空白。
        //   守卫锚：backend/tests/frontend-module-parse.test.js（语法级·真解析）。
        el.innerHTML = `
            ${emotionHtml}
            <div class="hex-badge ${elementClass}" data-hexagram="${hexName}" data-element="${character.element || ''}">
                <span>${hexFirstChar}</span>
                <div class="hex-tooltip">
                    <div class="tooltip-title">${hexName}${trigrams ? ' · ' + trigrams : ''}</div>
                    <div class="tooltip-yao">${this._getHexTooltipYao(hexName)}</div>
                </div>
            </div>
            <div class="character-figure ${auraClass}">
                <!-- 六爻横向分带（TOUCH_POINTS 渲染；说明见上方 JS 注释）
                     ★判定承在**身体带**上（大矩形已 pointer-events:none）⇒ 根除"矩形互吞" -->
                <div class="character-bodyband">${touchPointsHtml}</div>
                <img class="char-avatar" data-character-id="${character.id}" src="${avatar}" alt="${character.name}" loading="lazy" />
            </div>
            <div class="character-name-label" title="点击切换聚焦">${character.name}</div>
            <div class="resonance-dots">${dots}</div>
        `;

        // ── 首图/换图容错（TD-20261231-CG-EMOTION-FE）──
        // ★去掉内联 onerror 回落占位（慢网/失败不闪 PLACEHOLDER）：换图只经 renderer 预加载成功后替换 src，
        //   失败不动 img.src ⇒ 旧图保留；仅「首图从未成功加载过」允许一次性占位兜底（此时无旧图可留）。
        const avatarImg = el.querySelector('.char-avatar');
        if (avatarImg) {
            avatarImg.addEventListener('load', () => { avatarImg.dataset.cgLoaded = '1'; });
            avatarImg.addEventListener('error', () => {
                if (avatarImg.dataset.cgLoaded === '1') return;            // 已有旧图：保留，不回落占位
                if (avatarImg.dataset.cgFallbackApplied === '1') return;   // 占位自身再失败：不递归
                avatarImg.dataset.cgFallbackApplied = '1';
                avatarImg.src = PLACEHOLDER_AVATAR;
            });
        }

        // ── 身体带 = 触碰：带内取归一化 y ⇒ 就近归爻（★x 由身体带几何保证·全高无死区） ──
        // ★判定**不挂**在 `.character-figure`（45vw 大矩形）上——实测相邻矩形重叠 61px，
        //   挂在矩形上会被邻居「吞」成死区；改挂**居中身体带**。
        const bodyBand = el.querySelector('.character-bodyband');
        if (bodyBand) {
            bodyBand.addEventListener('click', (ev) => {
                const rect = bodyBand.getBoundingClientRect();
                if (!rect.height) return;
                const ny = (ev.clientY - rect.top) / rect.height;
                const point = hitTestTouchBand(ny);
                if (point) {
                    ev.stopPropagation();
                    this._onTouchPoint(character, point);
                }
            });
        }

        // ── 名字标签 = 聚焦切换（丙案：身体归触碰、名字归"看她"） ──
        const nameLabel = el.querySelector('.character-name-label');
        if (nameLabel) {
            nameLabel.addEventListener('click', (ev) => {
                ev.stopPropagation();
                this._toggleFocus(character.id);
            });
        }

        // ── 徽记 = 聚焦切换（与名字标签同义；雷定音含"名字标签/徽记"二者） ──
        const moodTag = el.querySelector('.emotion-mood-tag');
        if (moodTag) {
            moodTag.addEventListener('click', (ev) => {
                ev.stopPropagation();
                this._toggleFocus(character.id);
            });
        }

        return el;
    }

    /** 聚焦切换（丙案）：已聚焦则取消，否则聚焦 */
    _toggleFocus(characterId) {
        if (this.speakerId === characterId) this.clearFocus();
        else this.focus(characterId);
    }

    /**
     * 触碰一个六点位（DESIGN-20260922-TOUCHMOOD §十三）
     * ① 亮起该角色心境徽记 ② 弹提示「碰了**谁**的哪个部位」 ③ 文案**填入**输入框
     * ★★**绝不自动发送**——发送与否完全交玩家（雷定音：「避免误触」的防线正在此处，不在命中精度）
     * ★★**文案与提示都带角色名**（雷 2026-09-22 追加）——见 `buildTouchText` 的注释：
     *   这是「通用的前端交互功能」，且以**文本承载"摸的是谁"**，解掉"对象丢失"。
     */
    _onTouchPoint(character, point) {
        const name = character.name || '她';   // character.name：通用（银蕊 / 轩辕霓裳 / …同一链路）
        this._showMoodBadge(character.id);

        // ★甲案（设计稿 §十六）：不同位置 → 读**她那一爻的身体物证**。
        //   ★降级纪律：`evidenceForYao` 查不到就返回 null（**绝不编造**）⇒ 提示只报部位，不硬凑一句。
        const ev = evidenceForYao(character.sixYao, point.yao);
        const evidenceLine = ev ? `——${summarizeEvidence(ev.text)}` : '';

        // 埋点（雷 2026-09-22「做好埋点」）：console 针 + localStorage 账本（照 renderer.logCGEvent 先例）
        logTouchEvent('touch', {
            charId: character.id, charName: name,
            yao: point.yao, body: point.bodyCoordinate, channel: point.channel,
            hasEvidence: !!ev, evidenceLen: ev ? ev.text.length : 0
        });

        // 复用主窗口既有 toast 路径（动态 import 避循环依赖·照 interactions.js:655 先例）
        // ★物证只进**提示**，不进**填入文案**——填入的是"我"说的话，不该夹带她的档案（见 buildTouchText）
        import('./menu-panel.js?v=91')
            .then(m => m.showToast(`你触到了${name}的【${point.yao}·${point.bodyCoordinate}】${evidenceLine}`, 'info'))
            .catch(() => {});

        const input = document.getElementById('dialogue-input');
        if (input) {
            const text = buildTouchText(point, character.name);
            // 已有输入时**追加**（不抹掉玩家已经打的字）
            input.value = input.value ? `${input.value} ${text}` : text;
            input.focus();
        }
    }

    /**
     * 徽记情绪键（**唯一出处** · 建槽与刷新**共用**）
     * ★与对话情绪标签同源：`resolveVisibleEmotion`（emotion-source.js）⇒ 归一交给既有 `_mapEmotionToKey`。
     * ★若刷新另写一套键映射，立刻构成"同一语义两处实现"（会典 85 §一② / 会典 87 §3.2）。
     */
    _moodKeyFor(emotion) {
        return this._mapEmotionToKey(resolveVisibleEmotion({ emotion }, false));
    }

    /**
     * ★刷新某角色的心境徽记。
     *
     * 【缘起 · 雷 2026-09-22 实测】「立角色 NPC 头顶这个情绪表情的 UI，似乎没有跟着角色的表情走，
     *   刚才在进行林婉的对话时，一直都是同一个表情。」
     * 【根因】徽记只在 `_createSlot` 建槽时渲染一次；之后 VRC 情绪变了只换**立绘 CG**（`loadGalleryCGs`），
     *   徽记 DOM 再无人刷新 ⇒ 她演了一整场，头顶那枚表情还停在开场那个。
     *
     * ★TD-20270101-CG-EMOTION-SINGLE：`moodIntensity` 形参保留但不再消费（情绪纹已下线；徽记不按强度缩放）。
     * ★调用时机铁律：必须在 `loadGalleryCGs` 里**先于** CG 冷却/占用判断调用 ——
     *   徽记是廉价的，**不吃 CG 的 1.5s 冷却**；否则连续对话时徽记恰会被冷却期**冻住**（正是本 bug 的形状）。
     */
    updateMoodBadge(characterId, visibleEmotion, moodIntensity = null) {
        const slot = this.slots.get(characterId);
        const tag = slot?.el?.querySelector('.emotion-mood-tag');
        if (!tag) return;
        const key = this._moodKeyFor(visibleEmotion);
        if (tag.dataset.emotion === key) return;   // 幂等：同键不写（省 DOM 抖动）／情绪没变不重复出纹
        tag.dataset.emotion = key;
        // TD-20270101-CG-EMOTION-SINGLE：换 img 节点即让 CSS「引子 + 轻量循环」从引子重播（情绪切换才换图重播）
        tag.innerHTML = buildMoodBadgeIconMarkup(key);
        // 埋点：与触碰共用同一侦察账本（`[触碰-侦察]`·可 grep·`__dumpTouchJournal()` 可看）
        logTouchEvent('mood-refresh', { charId: characterId, emotionKey: key });
        // ★moodIntensity 形参保留但不再消费（情绪纹已下线、徽记不按强度缩放）；不改 renderer 透传链
    }

    /**
     * 心境徽记显隐（DESIGN-20260922-TOUCHMOOD）：点中谁，只显示谁的。
     * ★不做 toggle、不做计时器——重复点击自然幂等，不与聚焦手势打架。
     */
    _showMoodBadge(characterId) {
        const key = String(characterId);
        this.container.querySelectorAll('.character-slot').forEach(slot => {
            slot.classList.toggle('mood-shown', slot.dataset.id === key);
        });
    }

    _applyPosition(el, position) {
        if (!el || !position) return;
        const scale = position.scale || 1;
        // DEBUG 2026-07-09
        const stack = new Error().stack?.split('\n')?.slice(2, 5)?.join(' | ') || '';
        console.log('[StageManager] _applyPosition scale:', scale, 'classes:', el.className, 'transform:', el.style.transform, '->', this._buildTransform(scale), 'time:', performance.now(), 'stack:', stack);
        el.style.left = `${position.x}%`;
        el.style.setProperty('--slot-base-scale', scale);
        el.style.transform = this._buildTransform(scale);
        if (position.zIndex !== undefined) {
            el.style.zIndex = String(position.zIndex);
        }
    }

    _buildTransform(scale) {
        // [PROTOTYPE-v2.0] 增加 translateY(-50%) 配合 CSS top:50% 实现垂直居中
        return `translateX(-50%) translateY(-50%) scale(${scale})`;
    }

    _getAuraClass(yuanxiang = 0) {
        if (yuanxiang >= 0.7) return AURA_CLASSES.friend;
        if (yuanxiang >= 0.3) return AURA_CLASSES.neutral;
        return AURA_CLASSES.hostile;
    }

    _getElementClass(element = '') {
        const map = {
            wood: 'element-wood',
            fire: 'element-fire',
            earth: 'element-earth',
            metal: 'element-metal',
            water: 'element-water'
        };
        return map[element.toLowerCase()] || 'element-default';
    }

    _getHexTooltipYao(hexagramName = '') {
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

    _waitAnim(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}
