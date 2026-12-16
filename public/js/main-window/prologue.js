/**
 * 序章渲染器（TD-20260914-PROLOGUE-P0 S3/S5·雷 2026-09-14 按推荐定音施工）
 *
 * 职责：主窗口内全屏序章遮罩——逐屏浮现（复用逐字速度偏好）· 跳过 · 「进入世界」收尾 · 银蕊立绘。
 * 边界（照令）：
 *   - 纯前端、零 AI、零新路由；置位走既有 PUT /api/user/saves/:id（只发 {data:{intro}}·最小面·不触发 N2）
 *   - 判定 = intro && intro.seen === false（老档无字段 = 不播·判例㉓）
 *   - 银蕊立绘取不到不报错（降级纯文本·V5）；她是世界的人，是否在场由数据侧决定
 *   - 遮罩为全屏层（z-index 压过背景 CG 与舞台），不替换 stage、不侵入 renderer.js
 * 纯函数（shouldPlayPrologue / resolvePrologueScreens / findEmotionCG）零 DOM 依赖，置顶导出供钉。
 */

import { saveApi, characterApi } from './api.js?v=69';
import { state } from './state.js?v=69';
import { TYPEWRITER_SPEEDS, DEFAULT_TYPEWRITER_SPEED } from './config.js?v=69';

/**
 * ★**缺配置时的兜底**（★**非硬编码依赖**·判：保留）：
 *   · 权威源 = 配置 `game.config.prologue.recapCompanion`（本批 2026-10-16 去硬编码）；
 *   · 本常量**只在配置缺失时**生效 —— 旧版是"**无条件**用这个字面量"，现在是"**配置优先、缺才兜底**"
 *     ⇒ ★依赖关系已反转（字面量不再是权威源）。
 *   ★为什么保留：配置缺失时行为与旧版**逐字同** —— "降级纯文本"（设计内）与"丢立绘"（视觉回归）是两件事。
 *   ★若上级要求"严格无字面量"：删本常量即可（缺配置 ⇒ 无立绘·不抛错·不影响进入世界）。
 */
const DEFAULT_RECAP_COMPANION = '银蕊';

// ─────────────────────────── 纯函数区（零 DOM 依赖）───────────────────────────

// 标记内为纯函数——测试用「源码切片 eval」钉真代码（勿在标记内引入 DOM/API 依赖）。
// ==PROLOGUE_PURE_BEGIN==
/**
 * ★序章配置读口（前端侧·**旧形**）——形状仍是 `game.config.prologue`（**未改名/未改形状**）。
 * ★TD-20261016-OPENING-ARCH（丙案）起：**新读口 = `getOpeningConfig`（opening 优先）**；
 *   本函数保留为**旧形读口**（`prologue-p0` 10b 锚 + "双读窗口"）。
 */
export function getPrologueConfig(game) {
    return game?.config?.prologue || null;
}

/**
 * ★★开场配置唯一读口（丙案·前端侧）：`{ version, sequence[] }`
 *
 * 读取优先级（★与后端 `services/prologueConfigService.getOpeningConfig` **同口径**）：
 *   ① `game.config.opening.sequence`（非空）⇒ 原样
 *   ② 缺 ⇒ ★**【合成】由 `game.config.prologue` 合成 1 条 instance**（逐字映射）
 *   ★后端已把模板 fallback 注入 `GET /api/games/:slug` 的 payload（opening 与 prologue **双读窗口**）
 *     ⇒ 前端**只认 payload**，不自己读模板文件。
 */
export function getOpeningConfig(game) {
    const opening = game?.config?.opening;
    if (opening && Array.isArray(opening.sequence) && opening.sequence.filter((x) => x && String(x.id || '').trim()).length) {
        return { version: opening.version || 1, sequence: opening.sequence };
    }
    // ★合成：旧 config.prologue ⇒ 1 条 instance（★与后端 `_synthInstanceFromPrologue` 逐字同映射）
    const p = game?.config?.prologue;
    if (!p || typeof p !== 'object') return null;
    return {
        version: p.version || 1,
        sequence: [{
            id: 'prologue',
            enabled: true,
            version: p.version || 1,
            sceneId: String(p.sceneId || '').trim(),
            screens: Array.isArray(p.screens) ? p.screens : [],
            // ★★companionRef = 展示位（★不再作门槛判据）
            companionRef: String(p.recapCompanion || '').trim(),
            establishedFact: {
                entryName: String(p.recapEntryName || '').trim(),
                sectionTitle: '序章既定事实',
                gate: { seenKey: 'prologue', sceneIdRef: 'self' }
            }
        }]
    };
}

/** ★开场序列（永远返回数组·空 ⇒ `[]`） */
export function resolveOpeningSequence(game) {
    const cfg = getOpeningConfig(game);
    return (cfg && Array.isArray(cfg.sequence)) ? cfg.sequence : [];
}

/**
 * ★"该实例是否没播过"（★与后端 `establishedFactsService.isInstanceSeen` **同口径的"已播"半边**）：
 *   · 默认实例 `prologue`：**兼容老档扁平形状** `intro.seen === false`（★老档无扁平字段 = 已看过 = 不播）
 *   · 其它 id：**无记录 = 未播 ⇒ 播**（★新加的开场实例对老档**应当播**：它"没播过"）
 *   ★与后端的分工：前端**播过**才写 `intro[<id>].seen=true`；后端只认 `=== true` ⇒ **事实在后**
 *     （"先播、后进既定事实"是设计内顺序，不是失配）。
 */
export function shouldPlayInstance(save, id) {
    const intro = save?.data?.intro;
    if (!intro || typeof intro !== 'object') return false;
    const key = String(id || '').trim();
    if (!key) return false;
    const nested = intro[key];
    if (nested && typeof nested === 'object') return nested.seen === false;
    if (key === 'prologue') return intro.seen === false;   // ★老档例外：无扁平字段 = 已看过（不打扰）
    return true;                                            // ★其它实例：无记录 = 未播
}

/**
 * ★★遍历 `sequence` 找**第一个未播的 instance**（丙案核心：列表 + 实例 + 一次性状态）。
 * ★与"选择出生地"同范式：候选列表（`sequence`）→ 逐个判一次性状态 → 取第一个可播的。
 * ★今天只有 1 条 ⇒ 行为与旧 `shouldPlayPrologue` **逐字同**。
 */
export function pickFirstUnplayed(sequence, save) {
    for (const inst of (Array.isArray(sequence) ? sequence : [])) {
        if (!inst || inst.enabled === false) continue;
        if (shouldPlayInstance(save, inst.id)) return inst;
    }
    return null;
}

/**
 * ★`companionRef`（立绘角色）——★**可选·仅展示**：缺省 ⇒ 返回 `''`
 *   （★调用方据此**不取立绘** ⇒ ★"无立绘·不抛错"，不再回落到硬编码角色名）。
 */
export function companionOf(instance) {
    const v = instance && instance.companionRef;
    return (typeof v === 'string') ? v.trim() : '';
}

/**
 * 首次判定：要不要播序章（**旧形·保留**）。
 * ★老档无 intro 字段 = 按已看过处理（不打扰老档）——判定必须是显式 === false，勿写成真值判断。
 */
export function shouldPlayPrologue(save) {
    const intro = save?.data?.intro;
    return Boolean(intro && intro.seen === false);
}

/**
 * 取序章屏序列（**旧形·保留**）。读侧 fallback 已在后端 GET /api/games/:slug 兜底（模板即权威），
 * 这里只认 game.config.prologue；结构不合法返回 null（调用方降级直接进入）。
 */
export function resolvePrologueScreens(game) {
    const prologue = getPrologueConfig(game);
    if (!prologue || !Array.isArray(prologue.screens) || prologue.screens.length === 0) {
        return null;
    }
    return prologue.screens;
}

/**
 * S5：从角色列表找指定角色的指定情绪 CG（高清 emotionCGs·勿取 .th.png 缩略 avatar）。
 * 找不到返回 null——降级纯文本是设计内行为，不是错误。
 */
export function findEmotionCG(characters, name, emotionKey = 'calm') {
    const ch = (characters || []).find(c => c?.name === name);
    return ch?.visual?.emotionCGs?.[emotionKey] || null;
}
/**
 * ★P3b：按**档级账本** `save.data.opening` 选开场实例（纯函数·零 DOM）。
 *
 * 「出生地=开场地」：记账已由后端开档物化写好（instanceId/startSceneId/beads）；
 * 播放器只认账本，不再拿全局 config 的第一条套到任何出生地。
 *
 * 判定表（P1 锁位 C-2）：
 *   · 账本无 `instanceId` 键（旧档/P3a 期档）⇒ 回退旧判据 `pickFirstUnplayed`（intro.seen）
 *   · `instanceId` 为 null/'' ⇒ **不播**（未配开场·诚实直入）
 *   · `playedAt` 已置 ⇒ 不播
 *   · 有 id ⇒ 只播该实例（找不到 ⇒ 不播；不跨实例兜底）
 */
export function resolveLedgerInstance(sequence, save) {
    const seq = Array.isArray(sequence) ? sequence : [];
    const ledger = save && save.data && save.data.opening;
    if (ledger && typeof ledger === 'object' && Object.prototype.hasOwnProperty.call(ledger, 'instanceId')) {
        if (ledger.playedAt) return null;
        const id = String(ledger.instanceId || '').trim();
        if (!id) return null;
        return seq.find((i) => i && i.enabled !== false && String(i.id || '').trim() === id) || null;
    }
    return pickFirstUnplayed(seq, save);
}

/**
 * ★G-1/B 案：作者脚本变量替换（纯函数·零 DOM）。
 * v1 白名单 `{{startScene}}` → 出生地场景名；缺值 ⇒ 「此地」（不抛错、不留占位符）。
 */
export function applyOpeningVars(text, vars = {}) {
    const s = text == null ? '' : String(text);
    const startScene = String(vars.startScene || '').trim() || '此地';
    return s.replace(/\{\{\s*startScene\s*\}\}/g, startScene);
}

// ==PROLOGUE_PURE_END==

// ─────────────────────────── 置位（写口最小面）───────────────────────────

/**
 * 播完/跳过 ⇒ 置 seen（V3：跳过后不再重播）。
 * 只发 {data:{intro}}——data 顶层浅合并不动 userCharacter（离昭 §1.5 实测），N2 不触发。
 *
 * ★★死字段登记（TD-20261016-PROLOGUE-FRAME · **只登记·不删**·判例㉑/㉓）：
 *   · `data.intro.version` —— **只写不读**：写点 = 本函数（值源 `prologue.version || 1`）+
 *     建档默认（`routes/userSaves.js` 的 `saveData.intro = { seen:false, seenAt:null, version:1 }`）；
 *     ★全仓**零读取点**（`intro.version` 无任何读者）·`schemas/registry-*.json` 自陈"语义待定义"。
 *     ⇒ 语义未定音前**不动**（删字段会牵动建档契约与老档形状）；本批只把它钉在案上。
 *   · `screens[].bg` / `screens[].hold` —— **零消费**（模板 5 屏各有 `bg:null`/`hold:0`；
 *     渲染只读 `speaker`/`text`/`emotionCG`，见下方 `showScreen`）⇒ 同样只登记、不删。
 */
async function markIntroSeen(saveId, version = 1, instanceId = 'prologue', save = null) {
    const id = String(instanceId || 'prologue').trim() || 'prologue';
    // ★★`data.intro` **形状不变**（判例㉓）：默认实例继续写**老的扁平三键**（字节级同旧）；
    //   ★非默认实例才写**嵌套键** `intro[<id>]`（今天无第二条 instance ⇒ 该支零执行）。
    const intro = (id === 'prologue')
        ? { seen: true, seenAt: new Date().toISOString(), version }
        : { [id]: { seen: true, seenAt: new Date().toISOString(), version } };
    // ★P3b：有档级账本（含 instanceId 键）⇒ 同发**完整** opening 对象（PUT 是 data 级浅合并；
    //   只发 playedAt 会抹掉 instanceId/beads —— 后端另有一格嵌套合并守卫，此处仍整对象回写）。
    const prev = save && save.data && save.data.opening;
    if (prev && typeof prev === 'object' && Object.prototype.hasOwnProperty.call(prev, 'instanceId')) {
        const opening = { ...prev, playedAt: new Date().toISOString() };
        await saveApi.update(saveId, { data: { intro, opening } });
        return;
    }
    // 旧档/无账本：逐字保留旧写口（prologue-p0 源码钉）
    await saveApi.update(saveId, { data: { intro } });
}

// ─────────────────────────── 渲染（DOM）───────────────────────────

const OVERLAY_ID = 'prologue-overlay';
const Z_INDEX = 10000; // 全屏遮罩：压过 background-layer 与舞台（S4 行位约束）

function buildOverlay() {
    const el = document.createElement('div');
    el.id = OVERLAY_ID;
    el.style.cssText = [
        'position:fixed', 'inset:0', `z-index:${Z_INDEX}`,
        'background:rgba(8,8,14,0.97)',
        'display:flex', 'flex-direction:column', 'align-items:center', 'justify-content:center',
        'cursor:pointer', 'user-select:none'
    ].join(';');

    const textWrap = document.createElement('div');
    textWrap.style.cssText = 'max-width:760px;padding:0 32px;position:relative;z-index:2';

    const speaker = document.createElement('div');
    speaker.style.cssText = 'font-size:15px;letter-spacing:6px;color:#8a6d3b;margin-bottom:18px;min-height:20px';

    const text = document.createElement('div');
    text.style.cssText = [
        'font-size:20px', 'line-height:2.1', 'color:#d8cfc0',
        'font-family:"Microsoft YaHei","PingFang SC",serif', 'white-space:pre-wrap', 'min-height:180px'
    ].join(';');

    textWrap.appendChild(speaker);
    textWrap.appendChild(text);
    el.appendChild(textWrap);

    const cg = document.createElement('img');
    cg.style.cssText = [
        'position:absolute', 'right:3vw', 'bottom:0', 'height:62vh', 'max-width:38vw',
        'object-fit:contain', 'object-position:bottom', 'z-index:1',
        'opacity:0', 'transition:opacity 0.8s ease', 'pointer-events:none'
    ].join(';');
    el.appendChild(cg);

    const dots = document.createElement('div');
    dots.style.cssText = 'position:absolute;bottom:26px;left:50%;transform:translateX(-50%);display:flex;gap:10px;z-index:2';
    el.appendChild(dots);

    const skip = document.createElement('button');
    skip.textContent = '跳过 ›';
    skip.style.cssText = [
        'position:absolute', 'top:22px', 'right:28px', 'z-index:3',
        'background:transparent', 'border:1px solid rgba(216,207,192,0.35)', 'border-radius:3px',
        'color:rgba(216,207,192,0.75)', 'font-size:13px', 'letter-spacing:3px',
        'padding:6px 16px', 'cursor:pointer'
    ].join(';');
    el.appendChild(skip);

    document.body.appendChild(el);
    return { el, speaker, text, cg, dots, skip };
}

/**
 * ★★播**一个开场实例**（丙案·泛化：`playOpening(instance, {save, gameId, saveId})`）。
 * 返回 Promise<boolean>：true = 播完并已置位；false = 无需播放（无屏）。
 * 任意异常由调用方（main.js）catch 降级直接进入——开场永不该挡住进世界。
 *
 * ★**播放行为逐字不变**（逐字浮现 / 跳过 / 遮罩 / 末屏收尾）：本函数体 = 原 `playPrologue` 主体，
 *   只把"屏序列 / 立绘角色 / 版本 / 实例 id"从**入参 instance** 取（原为逐项读 `config.prologue`）。
 * ★`companionRef` = **可选·仅展示**：缺省 ⇒ **不取立绘**（`needCG` 为假）⇒ ★**无立绘·不抛错**。
 */
export async function playOpening(instance, { save, gameId, saveId } = {}) {
    const screens = (instance && Array.isArray(instance.screens)) ? instance.screens : null;
    if (!screens || screens.length === 0) return false;

    // ★G-1/B 案：变量源 = 档级账本（物化时写入 startSceneName）；缺 ⇒ applyOpeningVars 回落「此地」
    const openingVars = {
        startScene: (save && save.data && save.data.opening && save.data.opening.startSceneName) || ''
    };

    // ★立绘角色（★可选展示位·缺省 ⇒ ''）
    const companionName = companionOf(instance);

    // S5：开场立绘（一次取数·三屏复用；取不到 = 纯文本降级）
    let openingCG = null;
    const needCG = !!companionName && screens.some(s => s.speaker && s.emotionCG);
    if (needCG && gameId) {
        try {
            const res = await characterApi.list({ gameId, saveId });
            const list = res?.data?.data || res?.data || [];
            openingCG = findEmotionCG(list, companionName, 'calm');
        } catch (e) {
            console.warn('[Opening] 取开场立绘失败（降级纯文本）:', e.message);
        }
    }
    const yinruiCG = openingCG;   // ★旧局部名（DOM 段复用·零行为改动）

    const version = (instance && instance.version) || 1;
    const instanceId = (instance && instance.id) || 'prologue';
    // ★速度档白名单**不再各写一遍**：键集唯一权威 = `config.js` 的 `TYPEWRITER_SPEEDS`
    //   （实取：该表恰好 4 键 slow/medium/fast/instant ⇒ 与旧白名单**逐字等价**）；
    //   缺省档唯一权威 = `DEFAULT_TYPEWRITER_SPEED`（= 'medium'·旧字面量同值）。
    const speedKey = Object.prototype.hasOwnProperty.call(TYPEWRITER_SPEEDS, state.typewriterSpeed)
        ? state.typewriterSpeed
        : DEFAULT_TYPEWRITER_SPEED;
    const msPerChar = TYPEWRITER_SPEEDS[speedKey] ?? 50;

    const dom = buildOverlay();
    let finished = false;
    let typeTimer = null;

    const clearTypeTimer = () => { if (typeTimer) { clearInterval(typeTimer); typeTimer = null; } };

    const teardown = () => {
        clearTypeTimer();
        dom.el.remove();
    };

    return new Promise((resolve) => {
        const finish = async (how) => {
            if (finished) return;
            finished = true;
            teardown();
            try {
                await markIntroSeen(saveId, version, instanceId, save);
            } catch (e) {
                // 置位失败不阻塞进世界（下回进还会播·可复现可修）
                console.warn('[Prologue] intro 置位失败（下次进入将重播）:', e.message);
            }
            console.log(`[Prologue] 开场结束（${how}）·已置 seen（实例=${instanceId}）`);
            resolve(true);
        };

        let idx = 0;
        let typing = false;
        let fullText = '';

        const renderDots = () => {
            dom.dots.innerHTML = screens.map((_, i) =>
                `<span style="width:6px;height:6px;border-radius:50%;display:inline-block;` +
                `background:${i === idx ? '#8a6d3b' : 'rgba(216,207,192,0.25)'}"></span>`
            ).join('');
        };

        const showScreen = () => {
            const scr = screens[idx];
            dom.speaker.textContent = scr.speaker || '';
            // ★G-1/B 案：屏幕文本变量替换（{{startScene}} → 出生地场景名；缺 ⇒ 此地）
            fullText = applyOpeningVars(scr.text || '', { startScene: openingVars.startScene });
            renderDots();

            // 立绘：仅当本屏有 speaker+emotionCG 且取到了 CG
            if (scr.speaker && scr.emotionCG && yinruiCG) {
                dom.cg.src = yinruiCG;
                dom.cg.style.opacity = '0.92';
            } else {
                dom.cg.style.opacity = '0';
            }

            if (msPerChar <= 0 || speedKey === 'instant') {
                dom.text.textContent = fullText;
                typing = false;
                return;
            }
            typing = true;
            dom.text.textContent = '';
            let pos = 0;
            clearTypeTimer();
            typeTimer = setInterval(() => {
                pos += 1;
                dom.text.textContent = fullText.slice(0, pos);
                if (pos >= fullText.length) {
                    clearTypeTimer();
                    typing = false;
                }
            }, msPerChar);
        };

        const advance = () => {
            if (finished) return;
            if (typing) { // 打字中 ⇒ 先补全本屏
                clearTypeTimer();
                dom.text.textContent = fullText;
                typing = false;
                return;
            }
            if (idx < screens.length - 1) {
                idx += 1;
                showScreen();
            } else {
                finish('末屏点击');
            }
        };

        dom.el.addEventListener('click', advance);
        dom.skip.addEventListener('click', (e) => { e.stopPropagation(); finish('跳过'); });
        window.addEventListener('keydown', function onKey(e) {
            if (finished) { window.removeEventListener('keydown', onKey); return; }
            if (e.key === 'Escape') finish('Esc 跳过');
        });

        showScreen();
    });
}

/**
 * ★**薄包装**（`playPrologue`·旧签名保留·★行为逐字不变）：
 *   由**旧 `game.config.prologue`** 合成 1 条 instance（★与后端 `_synthInstanceFromPrologue` 同映射），
 *   再走 `playOpening`。★调用方（老代码/老测试）无需改。
 *
 * ★`recapCompanion` 缺省 ⇒ 用兜底常量（`DEFAULT_RECAP_COMPANION`·★**非硬编码依赖**：
 *   权威源=配置，兜底只为"缺配置时与旧版逐字同"）；★`playOpening` 直调时**无兜底**
 *   （`companionRef` 缺省 ⇒ 无立绘·不抛错）。
 */
export async function playPrologue({ save, game, gameId, saveId }) {
    const legacy = getPrologueConfig(game);
    if (!legacy) return false;
    const screens = resolvePrologueScreens(game);
    if (!screens || !shouldPlayPrologue(save)) return false;
    const instance = {
        id: 'prologue',
        enabled: true,
        version: legacy.version || 1,
        sceneId: String(legacy.sceneId || '').trim(),
        screens,
        companionRef: String(legacy.recapCompanion || '').trim() || DEFAULT_RECAP_COMPANION,
        establishedFact: {
            entryName: String(legacy.recapEntryName || '').trim(),
            sectionTitle: '序章既定事实',
            gate: { seenKey: 'prologue', sceneIdRef: 'self' }
        }
    };
    return playOpening(instance, { save, gameId, saveId });
}
