import { state } from './state.js?v=84';

/**
 * 舞台动态站位引擎
 * 负责根据角色数量、权重、锚点等计算舞台站位坐标
 *
 * 设计原则：
 * - 与 StageManager 解耦：只负责纯计算，不操作 DOM
 * - 与 camera.js 边界清晰：本模块负责角色个体 scale 的多人自适应，camera.js 负责整个舞台容器的镜头档位
 */

export const LAYOUT_MODES = {
    EQUAL: 'equal',
    WEIGHT: 'weight',
    AUTO: 'auto'
};

export const STAGE_ANCHORS = {
    HERO: 'hero',
    CENTER: 'center',
    LEFT: 'left',
    FAR_LEFT: 'far-left',
    RIGHT: 'right',
    FAR_RIGHT: 'far-right'
};

const ANCHOR_X_MAP = {
    [STAGE_ANCHORS.HERO]: 50,
    [STAGE_ANCHORS.CENTER]: 50,
    [STAGE_ANCHORS.LEFT]: 25,
    [STAGE_ANCHORS.FAR_LEFT]: 12,
    [STAGE_ANCHORS.RIGHT]: 75,
    [STAGE_ANCHORS.FAR_RIGHT]: 88
};

const DEFAULT_OPTIONS = {
    layoutMode: LAYOUT_MODES.AUTO,
    distanceScaler: 1.0,
    zoomFactor: 1.0,
    stageWidth: 100,
    autoThreshold: 5,
    autoSceneMood: 'none'
};

// VRC slot → 水平位置百分比
const VRC_SLOT_X_MAP = {
    'center': 50,
    'left': 25,
    'right': 75,
    'hidden': -1000 // 移出舞台可视区
};

/**
 * 解析布局模式
 * 自动模式策略链：
 * 1. 角色含 stageAnchor → 锚点（作者意图优先）
 * 2. 角色含 weight → 权重
 * 3. 人数 ≥ autoThreshold → 等距（防止重叠）
 * 4. 兜底 → 等距
 *
 * 2026-07-08: 移除「氛围标记 → 权重」分支。
 * autoSceneMood 仅为内部测试参数，不再影响真实布局。
 */
function hasVRCSlot(characters) {
    const vrcStates = state._vrcCharacterStates;
    if (!vrcStates) return false;
    return characters.some(c => vrcStates[c.id]?.slot && vrcStates[c.id].slot !== 'auto');
}

function resolveLayoutMode(characters, mode, autoThreshold, autoSceneMood) {
    // fixed 模式或任意角色有 VRC slot 建议 → 使用 VRC 锚点布局
    if (mode === 'fixed' || hasVRCSlot(characters)) {
        return 'vrc-anchor';
    }

    if (mode === LAYOUT_MODES.EQUAL || mode === LAYOUT_MODES.WEIGHT) {
        return mode;
    }

    if (characters.some(c => c.stageAnchor)) {
        return 'anchor';
    }

    if (characters.some(c => c.weight != null && c.weight !== 1)) {
        return LAYOUT_MODES.WEIGHT;
    }

    const n = characters.length;
    if (n >= autoThreshold) {
        return LAYOUT_MODES.EQUAL;
    }

    return LAYOUT_MODES.EQUAL;
}

/**
 * 计算自适应缩放
 * 每增 1 人衰减 3%，下限 0.70
 */
function computeAutoScale(n, zoomFactor = 1.0) {
    const base = n <= 1 ? 1.0 : Math.max(0.70, 1.0 - (n - 1) * 0.03);
    const typedZoom = typeof zoomFactor === 'number' ? zoomFactor : parseFloat(zoomFactor);
    const result = base * typedZoom;
    // DEBUG 2026-07-09
    console.log('[StageLayout] computeAutoScale n:', n, 'rawZoom:', zoomFactor, 'type:', typeof zoomFactor, 'typedZoom:', typedZoom, 'base:', base, 'result:', result);
    return result;
}

/**
 * 计算两侧留白
 * 人少时留白宽，人多时留白窄
 */
function computeAutoMargin(n, distanceScaler = 1.0) {
    let margin;
    if (n <= 2) {
        margin = 15;
    } else {
        margin = Math.max(5, 15 - (n - 2) * 2.5);
    }
    // 应用距离系数，但限制在合理范围
    return Math.max(2, Math.min(20, margin * distanceScaler));
}

/**
 * 等距分布
 * 角色沿水平线均匀分布，中间角色 z-index 最高
 */
function computeEqualSpacing(characters, options) {
    const n = characters.length;
    // DEBUG 2026-07-09
    console.log('[StageLayout] computeEqualSpacing options:', JSON.stringify(options), 'n:', n);
    if (n === 0) return [];
    if (n === 1) {
        return [{
            id: characters[0].id,
            x: 50,
            scale: computeAutoScale(1, options.zoomFactor),
            zIndex: 5
        }];
    }

    const margin = computeAutoMargin(n, options.distanceScaler);
    const usable = options.stageWidth - margin * 2;
    const scale = computeAutoScale(n, options.zoomFactor);
    const centerIdx = (n - 1) / 2;
    const maxDistFromCenter = Math.max(centerIdx, 0.01);

    const result = characters.map((c, i) => {
        const distFromCenter = Math.abs(i - centerIdx);
        // 离中心越近 z-index 越高，产生"近景遮挡远景"的层次
        const zIndex = Math.round(5 - 4 * (distFromCenter / maxDistFromCenter));
        return {
            id: c.id,
            x: margin + usable * i / (n - 1),
            scale,
            zIndex
        };
    });
    // DEBUG 2026-07-09
    console.log('[StageLayout] computeEqualSpacing result:', JSON.stringify(result));
    return result;
}

/**
 * 权重分布
 * 按角色 weight 分配水平空间
 */
function computeWeightedPositions(characters, options) {
    const n = characters.length;
    if (n === 0) return [];

    const totalWeight = characters.reduce((sum, c) => sum + (c.weight || 1), 0);
    const margin = computeAutoMargin(n, options.distanceScaler);
    const usable = options.stageWidth - margin * 2;
    const scale = computeAutoScale(n, options.zoomFactor);

    let cumWeight = 0;
    return characters.map(c => {
        const w = c.weight || 1;
        cumWeight += w;
        const center = (cumWeight - w / 2) / totalWeight;
        return {
            id: c.id,
            x: margin + center * usable,
            scale,
            zIndex: 1
        };
    });
}

/**
 * 锚点分布
 * 按作者意图将角色置于指定锚点位置；同锚点多角色时微调偏移
 */
function computeAnchorPositions(characters, options) {
    const n = characters.length;
    if (n === 0) return [];

    const scale = computeAutoScale(n, options.zoomFactor);

    // 按锚点分组
    const anchorGroups = new Map();
    characters.forEach(c => {
        const anchor = c.stageAnchor || STAGE_ANCHORS.CENTER;
        if (!anchorGroups.has(anchor)) anchorGroups.set(anchor, []);
        anchorGroups.get(anchor).push(c);
    });

    return characters.map(c => {
        const anchor = c.stageAnchor || STAGE_ANCHORS.CENTER;
        const group = anchorGroups.get(anchor);
        const idx = group.indexOf(c);
        const offsetIdx = idx - (group.length - 1) / 2;
        const offset = group.length > 1 ? offsetIdx * 8 : 0;

        return {
            id: c.id,
            x: (ANCHOR_X_MAP[anchor] || 50) + offset,
            scale,
            zIndex: 5
        };
    });
}

/**
 * 计算角色站位
 * @param {Array} characters - 角色数组，每个角色需包含 id，可选 weight/stageAnchor
 * @param {Object} options - 配置项
 * @returns {Array} [{ id, x, scale, zIndex }, ...]
 */
export function computePositions(characters, options = {}) {
    const opts = { ...DEFAULT_OPTIONS, ...options };
    // DEBUG 2026-07-09: 追踪 options 合并前后 zoomFactor
    console.log('[StageLayout] computePositions input zoomFactor:', options.zoomFactor, 'merged zoomFactor:', opts.zoomFactor, 'DEFAULT:', DEFAULT_OPTIONS.zoomFactor);

    const normalized = characters.map(c => ({
        ...c,
        id: c.id || c._id || `char_${Math.random().toString(36).slice(2)}`
    })).filter(c => c.id);

    const n = normalized.length;
    if (n === 0) return [];

    const layoutMode = resolveLayoutMode(
        normalized,
        opts.layoutMode,
        opts.autoThreshold,
        opts.autoSceneMood
    );
    // DEBUG 2026-07-09
    console.log('[StageLayout] computePositions resolved layoutMode:', layoutMode, 'n:', n, 'opts:', JSON.stringify(opts));

    switch (layoutMode) {
        case 'vrc-anchor':
            return computeVRCPositions(normalized, opts);
        case 'anchor':
            return computeAnchorPositions(normalized, opts);
        case LAYOUT_MODES.WEIGHT:
            return computeWeightedPositions(normalized, opts);
        case LAYOUT_MODES.EQUAL:
        default:
            return computeEqualSpacing(normalized, opts);
    }
}

/**
 * VRC slot 站位分布
 * 按 VRC 层建议的 left/center/right/hidden 放置角色；
 * 无 VRC slot 的角色回退到 stageAnchor 或居中。
 */
function computeVRCPositions(characters, options) {
    const n = characters.length;
    if (n === 0) return [];

    const vrcStates = state._vrcCharacterStates || {};
    const resolveSlot = (c) => {
        const vrc = vrcStates[c.id];
        return vrc?.slot || c.stageAnchor || 'center';
    };

    // 批 C1 止血：多人同时收到 center 槽位时不再按 8% 步进收拢，退回等距平铺；
    // 单人居中与 left/center/right 唯一槽位仍保持原 VRC 锚点布局。
    const centerCount = characters.filter(c => resolveSlot(c) === 'center').length;
    if (centerCount >= 2) {
        return computeEqualSpacing(characters, options);
    }

    const scale = computeAutoScale(n, options.zoomFactor);

    // 按 slot 分组，同 slot 多角色时微调偏移
    const slotGroups = new Map();
    characters.forEach(c => {
        const slot = resolveSlot(c);
        if (!slotGroups.has(slot)) slotGroups.set(slot, []);
        slotGroups.get(slot).push(c);
    });

    return characters.map(c => {
        const slot = resolveSlot(c);
        const group = slotGroups.get(slot);
        const idx = group.indexOf(c);
        const offsetIdx = idx - (group.length - 1) / 2;
        const offset = group.length > 1 ? offsetIdx * 8 : 0;

        return {
            id: c.id,
            x: (VRC_SLOT_X_MAP[slot] ?? ANCHOR_X_MAP[slot] ?? 50) + offset,
            scale,
            zIndex: slot === 'center' ? 5 : 3,
            hidden: slot === 'hidden'
        };
    });
}

/**
 * 便捷函数：重新计算单个角色的位置（用于聚焦偏移等）
 */
export function computeSinglePosition(character, options = {}) {
    const positions = computePositions([character], options);
    return positions[0] || { x: 50, scale: 1.0, zIndex: 1 };
}
