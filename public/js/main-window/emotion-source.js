/**
 * 情绪「唯一出处」（DESIGN-20260922-TOUCHMOOD 批1 · 锚 C）
 *
 * 存在理由（会典 85 §一②）：同一语义**不得有两套读侧优先级**。
 * 对话情绪标签（`#dialogue-emotion`）与舞台心境徽记（`.emotion-icon`）**必须同源**——
 * 玩家看到的「她说这句话时的情绪」与「立绘旁那枚徽记」只能是同一个答案。
 *
 * ★本次只**搬家不改值**：三级回退序逐字取自 `dialogue-service.js` 原 :401，
 *   行为零变化（既有语义不顺手改）。
 *
 * 施工依据：docs/运志/DESIGN-20260922-TOUCHMOOD_触碰交互与心境标识设计稿.md §2.1 / §十 锚C
 * ★锚 C：backend/tests/mood-badge-same-source.test.js（先红后绿）
 */

// ==MOOD_EMOTION_PURE_BEGIN==
/** 旁白段统一情绪（既有语义·逐字保留） */
const NARRATION_EMOTION = '叙述';

/** 三级回退的末级（既有语义·逐字保留） */
const VISIBLE_FALLBACK = '平静';

/**
 * 可见情绪的**唯一出处**：对话情绪标签与心境徽记**共用本函数**。
 * 回退序（搬家不改值）：`item.emotion` → `item.mood` → `'平静'`；旁白恒 `'叙述'`。
 *
 * @param {Object} item 承载情绪的对象（对话 item，或徽记侧的 `{ emotion: vrcEmotion }`）
 * @param {boolean} isNarration 是否旁白段
 * @returns {string} 中文情绪或英文八键（原样透传，归一由消费端既有映射表负责）
 */
function resolveVisibleEmotion(item, isNarration) {
    if (isNarration) return NARRATION_EMOTION;
    return item?.emotion || item?.mood || VISIBLE_FALLBACK;
}

/**
 * 会典 65 §二「8 种基础情绪键」的 emoji 参考列。
 * ★八键铁律：**不允许新增第 9 种**（更细的情绪走 Gallery V2 / VRC 微调 / 文本样式）。
 */
const MOOD_EMOJI = {
    calm: '😌', happy: '😊', sad: '😔', angry: '😠',
    surprise: '😲', hurt: '🤕', shy: '😳', serious: '😐'
};

/** 情绪键 → emoji；未知键降级 `calm`（★不新增键） */
function moodEmoji(key) {
    return MOOD_EMOJI[key] || MOOD_EMOJI.calm;
}
// ==MOOD_EMOTION_PURE_END==

export { NARRATION_EMOTION, VISIBLE_FALLBACK, resolveVisibleEmotion, MOOD_EMOJI, moodEmoji };
