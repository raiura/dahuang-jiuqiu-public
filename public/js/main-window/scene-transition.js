/**
 * P1-4: 场景切换过渡动画
 * 序列：当前场景淡出 → 暗角加深 → 卦象大字闪现 → 加载新场景 → 新场景淡入 → 暗角消退
 */

const PREFERS_REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function getOverlay() {
    return document.getElementById('scene-transition-overlay');
}

function getHexTitle() {
    return document.getElementById('transition-hex-title');
}

/** 短暂遮罩的默认时长（毫秒）。★"别写太死"：调用方可以覆盖，改默认只改这一处 */
export const BRIEF_MASK_MS = 320;

/**
 * 「短暂遮罩」—— 复用同一块 `#scene-transition-overlay`，只做一次快的黑场 + 卦象一闪
 *
 * 【做什么】遮住"换场"的那一下（不是完整过场：不做 game-container 淡出、不加载新场景）。
 *
 * 【为什么需要它（雷 2026-10-19 定音 · 施工令 §二十-3）】
 *   「现阶段可以暂时用短暂遮罩替代」半透明见景 —— 完整的皮影过场动画是**后续专批**，
 *   本批不新造动画语言，只把**现成的** `#scene-transition-overlay` 用短时长再跑一次。
 *
 * 【为什么和 `playSceneTransition` 分开、而不是加一个"短"参数进去】
 *   那个函数是"场景切换"的完整序列（淡出→暗角→卦象→加载→淡入，约 1.2s），
 *   塞一个 `brief` 分支会让两条完全不同的时序共用一份状态机（将来改一边必踩另一边）。
 *   故这里只复用**元素与 CSS 类**（`.simple-transition` + `.active` 是现成的），
 *   序列自己写 10 行。放弃的方案：让移动层直接操作 overlay 的 class ——
 *   那样"过场怎么演"会散在两个模块里（本仓判例「单一入口」）。
 *
 * 【失败/无元素】静默返回（一次遮罩不该把行程拖成错误）。
 *
 * @param {string} [hexagramName] 一闪而过的卦象大字（空 ⇒ 只黑场，不写占位符）
 * @param {number} [holdMs] 黑场保持时长
 */
export async function playBriefMask(hexagramName = '', holdMs = BRIEF_MASK_MS) {
    const overlay = getOverlay();
    if (!overlay) return;
    const hexTitle = getHexTitle();
    const hold = Math.max(0, Number(holdMs) || 0);

    // 低端设备/减少动画偏好：干脆只做一次极短的淡入淡出（不闪大字）
    if (PREFERS_REDUCED_MOTION) {
        overlay.classList.add('simple-transition', 'active');
        await sleep(Math.min(hold, 160));
        overlay.classList.remove('active');
        await sleep(120);
        overlay.classList.remove('simple-transition');
        return;
    }

    overlay.classList.add('simple-transition', 'active');
    if (hexTitle && hexagramName) {
        hexTitle.textContent = hexagramName;
        hexTitle.classList.add('active');
    }
    await sleep(hold);
    if (hexTitle) hexTitle.classList.remove('active');
    overlay.classList.remove('active');
    await sleep(180);
    overlay.classList.remove('simple-transition');
}

/**
 * 播放场景切换过渡动画
 * @param {string} hexagramName - 切换时显示的卦象名称
 * @param {Function} loadNewScene - 异步加载新场景的回调
 */
export async function playSceneTransition(hexagramName = '', loadNewScene = async () => {}) {
    const overlay = getOverlay();
    const hexTitle = getHexTitle();
    const gameContainer = document.getElementById('game-container');
    const statusEl = document.getElementById('transition-status-text');

    if (!overlay || !gameContainer) {
        await loadNewScene();
        return;
    }

    const clearStatus = () => {
        if (statusEl) {
            statusEl.classList.remove('active');
            statusEl.textContent = '';
        }
    };

    try {
        // 低端设备或用户偏好减少动画：简化为最短淡入淡出
        if (PREFERS_REDUCED_MOTION) {
            overlay.classList.add('simple-transition');
            overlay.classList.add('active');
            await sleep(200);
            if (statusEl) { statusEl.textContent = '天时推演中…'; statusEl.classList.add('active'); }
            await loadNewScene();
            clearStatus();
            overlay.classList.remove('active');
            await sleep(200);
            return;
        }

        // 1. 当前场景淡出
        gameContainer.style.transition = 'opacity 300ms ease';
        gameContainer.style.opacity = '0';
        await sleep(300);

        // 2. 暗角加深
        overlay.classList.add('active');
        await sleep(200);

        // 3. 卦象大字闪现
        if (hexTitle) {
            hexTitle.textContent = hexagramName || '???';
            hexTitle.classList.add('active');
            await sleep(500);
            hexTitle.classList.remove('active');
        } else {
            await sleep(500);
        }

        // ★2026-12-20（长距 /move 黑屏）：等回包/loadNewScene 期间不是一块纯黑，给出可读进度。
        if (statusEl) { statusEl.textContent = '天时推演中…'; statusEl.classList.add('active'); }

        // 4. 加载新场景（在暗角中进行，避免画面闪烁）
        await loadNewScene();

        // 5. 新场景淡入 + 暗角消退
        clearStatus();
        gameContainer.style.opacity = '1';
        overlay.classList.remove('active');
        await sleep(400);
    } finally {
        // ★2026-12-20：无论 loadNewScene 正常/抛错，都必须撤遮罩、还原可见性——
        //   旧实现抛错时 opacity=0/active 永留 ⇒ 黑屏锁死到 F5。
        clearStatus();
        gameContainer.style.opacity = '1';
        overlay.classList.remove('active');
        overlay.classList.remove('simple-transition');
        gameContainer.style.transition = '';
    }
}