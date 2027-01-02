/**
 * 心境徽记图标（TD-20270101-CG-EMOTION-SINGLE 单枚化 · 2027-01-01 20:11 用户定音）
 *
 * 作用：产头顶「心境徽记」`.emotion-mood-tag` 的图标标记（**单枚**）。
 *   左上角情绪纹（`.emotion-stripe`）已按本次定音下线；本模块现只服务徽记。
 *   · 八种情绪各一（与 emotion-source.js / 会典 65 §二八键同集；**不新增第 9 种键**）
 *   · 符号＝漫画常见符号（微风落叶 / 音符 / 泪滴 / 青筋 / 感叹号 / 冲击星 / 腮红斜线 / 竖线），
 *     采用 C 画法（毛笔手绘速写，黑白墨线 + 一点红）透明底本地图标（public/assets/emotion-icons/，128px 入库尺寸，徽记实际 36px）
 *   · 动效由 characters.css 的 CSS 关键帧驱动静态图：
 *     引子 4s 播一遍（弹入 0–360ms → 情绪动作 360–1040ms → 定格保持 1040–3200ms → 3200–4000ms 定格不动）
 *     → 之后转 `emotionBadgeIdle` 2.4s 轻量循环（infinite）；换图（新建 img）即重播引子
 *   · 只读 VRC 情绪；不改情绪来源（emotion-source.js 的唯一出处与回退序不动）
 *
 * ★本模块只产「图标标记」，不读状态、不写状态；
 *   触发时机与换图重播由 stage-manager.updateMoodBadge 在情绪键真正变化时把守（同键不重播）。
 * ★纯函数区供 Jest 真代码切片（照 touch-points.js 先例）。
 */

// ==EMOTION_STRIPE_PURE_BEGIN==
/** 八键铁律：与 emotion-source.js MOOD_EMOJI 同集；不允许新增第 9 种 */
const STRIPE_EMOTION_KEYS = ['calm', 'happy', 'sad', 'angry', 'surprise', 'hurt', 'shy', 'serious'];

/** 本地图标目录（不走外链图床；128px 入库尺寸，徽记按 36px 实际尺寸显示） */
const EMOTION_ICON_BASE_PATH = '/public/assets/emotion-icons/';

/** 头顶心境徽记图标显示尺寸（px，与 characters.css 的 .emotion-mood-tag 宽高一致） */
const MOOD_BADGE_ICON_SIZE = 36;

/**
 * 八种情绪的符号与动效配置：
 *   symbol    —— 符号中文名（与回执对照表一致）
 *   icon      —— public/assets/emotion-icons/ 下的本地 128px 透明 PNG
 *   animation —— characters.css 中对应的徽记引子关键帧名（emotionBadgeIntro<Key>）
 */
const STRIPE_CONFIG = {
    calm: {
        symbol: '微风落叶',
        icon: 'emotion-c-calm-128.png',
        animation: 'emotionBadgeIntroCalm'
    },
    happy: {
        symbol: '音符',
        icon: 'emotion-c-happy-128.png',
        animation: 'emotionBadgeIntroHappy'
    },
    sad: {
        symbol: '泪滴',
        icon: 'emotion-c-sad-128.png',
        animation: 'emotionBadgeIntroSad'
    },
    angry: {
        symbol: '青筋',
        icon: 'emotion-c-angry-128.png',
        animation: 'emotionBadgeIntroAngry'
    },
    surprise: {
        symbol: '感叹号',
        icon: 'emotion-c-surprise-128.png',
        animation: 'emotionBadgeIntroSurprise'
    },
    hurt: {
        symbol: '冲击星',
        icon: 'emotion-c-hurt-128.png',
        animation: 'emotionBadgeIntroHurt'
    },
    shy: {
        symbol: '腮红斜线',
        icon: 'emotion-c-shy-128.png',
        animation: 'emotionBadgeIntroShy'
    },
    serious: {
        symbol: '竖线',
        icon: 'emotion-c-serious-128.png',
        animation: 'emotionBadgeIntroSerious'
    }
};

/** 情绪键归一（未知键降级 calm，不新增键） */
function normalizeStripeKey(key) {
    return STRIPE_EMOTION_KEYS.includes(key) ? key : 'calm';
}

/** 头顶心境徽记图标内联标记：本地 128px 透明 PNG；引子+轻量循环由 CSS 关键帧驱动（换图即重播）；未知键降级 calm */
function buildMoodBadgeIconMarkup(key) {
    const cfg = STRIPE_CONFIG[normalizeStripeKey(key)];
    return '<img class="emotion-mood-tag-icon" src="' + EMOTION_ICON_BASE_PATH + cfg.icon + '"' +
        ' width="' + MOOD_BADGE_ICON_SIZE + '" height="' + MOOD_BADGE_ICON_SIZE + '"' +
        ' alt="" aria-hidden="true" draggable="false">';
}
// ==EMOTION_STRIPE_PURE_END==

export {
    STRIPE_EMOTION_KEYS,
    EMOTION_ICON_BASE_PATH,
    MOOD_BADGE_ICON_SIZE,
    STRIPE_CONFIG,
    normalizeStripeKey,
    buildMoodBadgeIconMarkup
};
