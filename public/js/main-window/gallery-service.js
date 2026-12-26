/**
 * Gallery V2 服务
 * 负责角色 CG 匹配、缓存与管理
 */

import { galleryV2Api } from './api.js?v=84';
import { state } from './state.js?v=84';

// 缓存：characterId -> { url, cgId, timestamp }
const cgCache = new Map();
const CACHE_TTL = 5 * 60 * 1000; // 5 分钟

// 中文情绪 → emotionCGs 键名
const EMOTION_MAP = {
    '平静': 'calm', 'calm': 'calm',
    '开心': 'happy', '高兴': 'happy', '快乐': 'happy', 'happy': 'happy',
    '生气': 'angry', '愤怒': 'angry', 'angry': 'angry',
    '悲伤': 'sad', '难过': 'sad', '伤心': 'sad', 'sad': 'sad',
    '惊讶': 'surprise', '惊奇': 'surprise', 'surprise': 'surprise',
    '受伤': 'hurt', '痛苦': 'hurt', 'hurt': 'hurt',
    '害羞': 'shy', '羞涩': 'shy', 'shy': 'shy',
    '严肃': 'serious', '凝重': 'serious', '认真': 'serious', 'serious': 'serious'
};

/**
 * 获取角色当前应显示的 CG URL
 * 优先使用 Gallery V2 智能匹配；失败则返回角色默认 avatar
 */
export async function getCharacterCG(characterId, context = {}) {
    if (!state.gameId || !characterId) return null;

    const cacheKey = `${characterId}:${context.emotion || ''}:${context.scene || ''}`;
    const cached = cgCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
        return cached.url;
    }

    try {
        const result = await galleryV2Api.match({
            gameId: state.gameId,
            characterId,
            context: {
                scene: context.scene || '',
                emotion: context.emotion || '',
                action: context.action || '',
                // ★FAVORCLEAN F-2（2026-12-14）· 死门标注（只标，不改行为、不接新数值）：
                //   此处仅**透传** `context.relationshipState || {}`；两个活调用点都不传该键
                //   —— `renderer.js` 的 `loadGalleryCGs` 只传 `{ emotion, currentCG }`
                //   —— 本文件 `preloadCharacterCGs` 调 `getCharacterCG(id)`（无 context）。
                //   ⇒ 后端 `models/gallery-v2.js` 的 `checkConstraints` 的 `minFavor/maxFavor` 门 = 死门
                //   （与 `playerMovementBeadService` ③ 档同构；见 `INV-20261214-FAVOR-DEADBRANCH` §六 R-1）。
                relationshipState: context.relationshipState || {},
                currentCG: context.currentCG || null
            },
            options: { maxResults: 1 }
        });

        const data = result?.data || result;
        const topMatch = data?.topMatch;

        if (topMatch && topMatch.url) {
            cgCache.set(cacheKey, {
                url: topMatch.url,
                cgId: topMatch._id || topMatch.id,
                timestamp: Date.now()
            });
            return topMatch.url;
        }
    } catch (error) {
        console.warn('[GalleryService] CG 匹配失败:', error.message);
    }

    // 回退：使用角色自带的 emotionCGs / avatar
    return getEmotionCGUrl(characterId, context.emotion);
}

/**
 * 从角色 visual.emotionCGs 中读取对应情绪 CG
 */
export function getEmotionCGUrl(characterId, emotion = '') {
    if (!characterId) return null;
    let char = state.characterCache?.get?.(characterId);
    if (!char) {
        char = state.characters.find(c =>
            (c.id === characterId || c._id === characterId)
        );
    }
    if (!char) return null;

    // ★V-30（2026-12-17 体验收口）：state.characterCache 存的是 Character 原始文档，
    // 表情 CG 在 visual.emotionCGs（顶层只有 normalized 的 state.characters 才有）。
    // 旧实现只读顶层 ⇒ 小头像恒回落 normalized avatar(calm)，不随情绪切换。
    // 兼容两种形状：优先取非空顶层（normalized），否则取 raw visual；空对象不得遮住另一份。
    const topCgs = char.emotionCGs;
    const visualCgs = char.visual && char.visual.emotionCGs;
    const cgs = (topCgs && typeof topCgs === 'object' && Object.keys(topCgs).length)
        ? topCgs
        : ((visualCgs && typeof visualCgs === 'object' && Object.keys(visualCgs).length) ? visualCgs : topCgs);
    if (cgs && typeof cgs === 'object') {
        const key = EMOTION_MAP[emotion.trim()] || 'calm';
        const cg = cgs[key] || cgs.calm || cgs[Object.keys(cgs)[0]];
        if (cg) return cg;
    }

    // raw 文档的默认头像也在 visual.avatar；normalized 角色则以顶层 avatar 为主。
    return char.avatar || char.visual?.avatar || char.portrait || null;
}

/**
 * 批量预加载角色 CG
 */
export async function preloadCharacterCGs(characterIds) {
    const results = await Promise.all(
        characterIds.map(async (id) => {
            const url = await getCharacterCG(id);
            return { id, url };
        })
    );
    return results.reduce((map, { id, url }) => {
        if (url) map.set(id, url);
        return map;
    }, new Map());
}

/**
 * 清除 CG 缓存
 */
export function clearCGCache() {
    cgCache.clear();
}

// ─── 背景 CG Key 解析（VRC 输出 → URL）────────────────────

// 静态映射表：VRC 输出的卦象/天气/场景 Key → 背景 CG URL
// TODO: 后续补充真实背景图片资产；当前使用场景已有 URL 作为占位
const BACKDROP_CG_MAP = {
    // 卦象 Key
    'hexagram_qian_tian': 'https://origin.picgo.net/2026/07/04/02_dca5507d6d28c100.png',
    'hexagram_kan_shui': 'https://origin.picgo.net/2026/07/04/02_dca5507d6d28c100.png',
    'hexagram_li_huo': 'https://origin.picgo.net/2026/07/04/02_dca5507d6d28c100.png',
    'hexagram_zhen_lei': 'https://origin.picgo.net/2026/07/04/02_dca5507d6d28c100.png',
    // 天气 Key
    'weather_snow': 'https://origin.picgo.net/2026/07/04/02_dca5507d6d28c100.png',
    'weather_rain': 'https://origin.picgo.net/2026/07/04/02_dca5507d6d28c100.png',
    // 场景 Key（VRC _deriveBackdropCG 输出）
    'scene_mountain_peak': 'https://origin.picgo.net/2026/07/04/02_dca5507d6d28c100.png',
    'scene_lake_moonlight': 'https://origin.picgo.net/2026/07/04/02_dca5507d6d28c100.png',
    'scene_rain_pavilion': 'https://origin.picgo.net/2026/07/04/02_dca5507d6d28c100.png',
    'scene_snow_garden': 'https://origin.picgo.net/2026/07/04/02_dca5507d6d28c100.png',
    'scene_mist_forest': 'https://origin.picgo.net/2026/07/04/02_dca5507d6d28c100.png',
    'scene_storm_cliff': 'https://origin.picgo.net/2026/07/04/02_dca5507d6d28c100.png',
    'scene_bonfire_night': 'https://origin.picgo.net/2026/07/04/02_dca5507d6d28c100.png',
    'scene_bamboo_grove': 'https://origin.picgo.net/2026/07/04/02_dca5507d6d28c100.png',
    'scene_stone_temple': 'https://origin.picgo.net/2026/07/04/02_dca5507d6d28c100.png',
    'scene_lotus_pond': 'https://origin.picgo.net/2026/07/04/02_dca5507d6d28c100.png',
    'scene_valley_mist': 'https://origin.picgo.net/2026/07/04/02_dca5507d6d28c100.png'
};

/**
 * 将 VRC 输出的卦象/天气/场景 Key 解析为背景 CG URL
 * @param {string} key - 如 "scene_mountain_peak"、"hexagram_kan_shui"、"weather_snow"
 * @returns {string|null} Picgo URL 或 null（无匹配时）
 */
export function resolveBackdropCG(key) {
    if (!key || typeof key !== 'string') return null;
    return BACKDROP_CG_MAP[key] || null;
}
