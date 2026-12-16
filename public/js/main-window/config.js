/**
 * 设计原型配置与占位数据
 * 后续可替换为后端 API 返回的真实数据
 */

export const ZOOM_LEVELS = {
    close: { scale: 1.25, label: '近景' },
    mid:   { scale: 1.0,  label: '中景' },
    far:   { scale: 0.78, label: '远景' }
};

export const DEFAULT_ZOOM = 'mid';

// 高级功能开关：解决 updateDialogueUI 只取对话数组第一条的问题。
// 开启后，后端一次返回多条对话时会写入队列，由用户点击/空格逐条推进。
// 默认关闭：保持旧行为，避免影响当前主线体验；后续作为高级叙事节奏功能单独研究。
export const ENABLE_MULTI_DIALOGUE_QUEUE = true;

// P1: 逐字显影速度档位（毫秒/字），instant=0 表示瞬间显示
export const TYPEWRITER_SPEEDS = {
    slow: 80,
    medium: 50,
    fast: 20,
    instant: 0
};
export const DEFAULT_TYPEWRITER_SPEED = 'medium';

// 本地占位头像（避免视觉测试依赖外部网络）
export const PLACEHOLDER_AVATAR = 'data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%27100%27 height=%27100%27%3E%3Crect fill=%27%23222%27 width=%27100%27 height=%27100%27/%3E%3Ctext x=%2750%25%27 y=%2755%25%27 fill=%27%23666%27 font-size=%2730%27 text-anchor=%27middle%27%3E%3F%3C/text%3E%3C/svg%3E';

// ============================================================
// @deprecated SCENE-OPENING-2026-0723: mockCharacters 和 mockDialogues
// 仅作为终极兜底（无存档/无场景/无角色时使用）。
// 正常路径走 renderOpeningNarration() 动态生成。
// ============================================================

/** @deprecated 仅兜底——后续数据治理完成后可移除 */
export const _mockCharacters_deprecated = [
    {
        id: 'char_a',
        name: '陆苍雪',
        avatar: PLACEHOLDER_AVATAR,
        hexagram: '雷天大壮',
        trigrams: '☳☰',
        element: 'wood',
        resonance: 2,
        emotion: '⚡ 震怒'
    },
    {
        id: 'char_b',
        name: '陆苍雪',
        avatar: PLACEHOLDER_AVATAR,
        hexagram: '水火既济',
        trigrams: '☵☲',
        element: 'water',
        resonance: 3,
        emotion: '凝重'
    },
    {
        id: 'char_c',
        name: '云无月',
        avatar: PLACEHOLDER_AVATAR,
        hexagram: '山雷颐',
        trigrams: '☶☳',
        element: 'earth',
        resonance: 2,
        emotion: '清冷'
    },
    {
        id: 'char_d',
        name: '沈夜白',
        avatar: PLACEHOLDER_AVATAR,
        hexagram: '地水师',
        trigrams: '☷☵',
        element: 'water',
        resonance: 1,
        emotion: '💧 疲惫'
    }
];

/** @deprecated 仅兜底——后续数据治理完成后可移除 */
// 2026-07-23 SCENE-OPENING: 正常路径不再使用此数据。
// 仅当无存档/无场景/无角色时作为终极 fallback。
export const _mockDialogues_deprecated = [
    {
        speaker: '旁白',
        emotion: '',
        resonance: 0,
        avatar: PLACEHOLDER_AVATAR,
        text: '你踏入了这个世界。'
    }
];
