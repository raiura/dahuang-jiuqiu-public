/**
 * 舞台镜头控制
 * 对整个 #stage-wrapper 做缩放，模拟相机拉近/推远
 */

import { ZOOM_LEVELS } from './config.js?v=84';
import { state } from './state.js?v=84';

let gsapReady = false;

export function initCamera() {
    // 检测 GSAP 是否加载（CDN 可能失败时降级为 CSS transition）
    gsapReady = typeof window.gsap !== 'undefined';
    applyZoom(state.zoomLevel, false);
}

/**
 * 设置镜头档位
 * @param {string} level - 'close' | 'mid' | 'far'
 * @param {boolean} animate - 是否使用动画
 */
export function setZoom(level, animate = true) {
    if (!ZOOM_LEVELS[level]) {
        console.warn('[Camera] 未知镜头档位:', level);
        return;
    }

    state.zoomLevel = level;
    applyZoom(level, animate);
    updateCameraButton(level);
}

export function cycleZoom() {
    const levels = Object.keys(ZOOM_LEVELS);
    const currentIndex = levels.indexOf(state.zoomLevel);
    const nextIndex = (currentIndex + 1) % levels.length;
    setZoom(levels[nextIndex]);
}

function applyZoom(level, animate) {
    const stage = document.getElementById('stage-wrapper');
    if (!stage) return;

    const { scale } = ZOOM_LEVELS[level];

    if (gsapReady && animate) {
        window.gsap.to(stage, {
            scale,
            duration: 0.5,
            ease: 'power2.out',
            transformOrigin: 'center center'
        });
    } else {
        stage.style.transition = animate ? 'transform 0.5s ease' : 'none';
        stage.style.transform = `scale(${scale})`;
    }
}

function updateCameraButton(level) {
    const btn = document.getElementById('btn-camera');
    if (btn) {
        btn.title = `镜头缩放：${ZOOM_LEVELS[level].label}`;
    }
}
