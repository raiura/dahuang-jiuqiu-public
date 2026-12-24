/**
 * P1-3: 辰刻时间轴
 * 显示十二辰、当前辰高亮、刻指针，点击展开元会运世简版
 */

import { state, setState } from './state.js?v=78';
// ★2026-10-10（`TD-20261010-VOICE-TOKEN-UI`）：`getGameTime` **提为公共模块** ——
//   ★本文件原有内联实现，与 `hud.js` / `panels.js` **逐字相同** ⇒ 收敛到一处（本仓「不重复实现」）。
import { getGameTime } from './game-time.js?v=78';

const SHI_CHEN = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];

// ★2026-10-10：`getGameTime` 已提为公共模块 `game-time.js`（★本处原实现删除·语义不变）

/**
 * 当前辰索引（0-11）
 * 口径（2026-08-18 雷指正修复）：gameTime.hour 本身就是 0-11 的十二辰索引
 * （与 hud.js getShichen 的 names[h % 12] 一致），一天 12 辰、非 24 小时制——
 * 此前 floor(h/2) 按 0-23 换算，午时(index 5)会错高亮到寅位。
 */
function getShiKe(hour = 0) {
    const h = parseInt(hour, 10) || 0;
    return { shiIndex: h % 12, keIndex: 0 };
}

/**
 * 渲染时间轴：高亮当前辰，移动刻指针
 */
export function updateTimeAxis() {
    const time = getGameTime();
    const { shiIndex } = getShiKe(time.hour);

    const marks = document.querySelectorAll('#time-axis .mark');
    marks.forEach((mark, i) => {
        mark.classList.toggle('active', i === shiIndex);
    });

    const pointer = document.getElementById('time-axis-pointer');
    if (pointer) {
        // 十二辰均分 100%，指针位于当前辰刻度中心（辰索引无更细的刻信息）
        const step = 100 / 12;
        const offset = step * shiIndex + step / 2;
        pointer.style.left = `${offset}%`;
    }

    // 同步展开面板数据
    document.getElementById('ta-origin') && (document.getElementById('ta-origin').textContent = time.origin ?? 1);
    document.getElementById('ta-epoch') && (document.getElementById('ta-epoch').textContent = time.epoch ?? 1);
    document.getElementById('ta-cycle') && (document.getElementById('ta-cycle').textContent = time.cycle ?? 1);
    document.getElementById('ta-era') && (document.getElementById('ta-era').textContent = time.era ?? 1);
    document.getElementById('ta-year') && (document.getElementById('ta-year').textContent = time.year ?? 1);
    document.getElementById('ta-month') && (document.getElementById('ta-month').textContent = time.month ?? 1);
    document.getElementById('ta-day') && (document.getElementById('ta-day').textContent = time.day ?? 1);
    // 时位显示地支名而非 0-11 索引（十二辰口径）
    document.getElementById('ta-hour') && (document.getElementById('ta-hour').textContent = SHI_CHEN[(time.hour ?? 0) % 12]);
}

/**
 * 绑定时间轴交互：点击展开/收起元会运世面板
 */
export function bindTimeAxisEvents() {
    const axis = document.getElementById('time-axis');
    const expanded = document.getElementById('time-axis-expanded');
    if (!axis || !expanded) return;

    // 2026-08-18：面板移出 #dialogue-layer（overflow 裁剪修复）后，
    // bottom 需按对话框实时高度锚定（对话框 min160/max320 随内容伸缩）
    const dialogueLayer = document.getElementById('dialogue-layer');
    const anchorPanel = () => {
        if (dialogueLayer) {
            expanded.style.bottom = (dialogueLayer.offsetHeight + 10) + 'px';
        }
    };
    anchorPanel();
    window.addEventListener('resize', anchorPanel);

    // P1-3: 点击时间轴任意位置（包括刻度）展开/收起
    const hint = document.getElementById('time-axis-hint');
    const toggleExpanded = (e) => {
        e.stopPropagation();
        anchorPanel();  // 展开前重新锚定（对话内容可能改变了框高）
        expanded.classList.toggle('active');
        // 轻改（2026-08-18）：提示箭头随展开态翻转
        if (hint) hint.textContent = expanded.classList.contains('active') ? '⏱ 时辰 · 点击收起 ▾' : '⏱ 时辰 · 点击推进 ▴';
    };
    axis.addEventListener('click', toggleExpanded);
    // 刻度 span 是 inline 元素，事件会冒泡；但为保险起见也绑定到每个 mark
    axis.querySelectorAll('.mark').forEach(mark => {
        mark.addEventListener('click', toggleExpanded);
    });

    // 点击其他地方收起
    document.addEventListener('click', (e) => {
        if (!axis.contains(e.target) && !expanded.contains(e.target)) {
            expanded.classList.remove('active');
        }
    });
}
