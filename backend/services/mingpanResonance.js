/**
 * 命盘共振检测（Y-E3 观法二·E3-3，2026-08-25 雷定音：零 AI 规则 + 保留 AI 判断接口）
 *
 * 雷定音原文：「这部分我们可以用零AI规则，但保留AI判断的接口，可以开放给玩家和用户自行判断是否需要AI介入。写好备注和注释。」
 *
 * 哲学（元册16 §1.1 命盘共振法则）：命盘=先天之「气」，经历=后天之「事」——
 * 「气」与「事」共振时变爻更易触发（应物哲学 §五：凝练时检测命盘共振→自动触发变爻经历）。
 *
 * 零 AI 规则：本命卦宫五行 vs 当前大运卦宫五行（WUXING_MATRIX 六亲视角）——
 *   同（比和）/ 我生（泄）/ 生我（相生）→ 共振命中（加成）；我克/克我 → 不命中或低加成。
 * 可复现性：命盘/卦象是确定数据——规则检测结果稳定（vs AI 判定会漂移）。
 *
 * AI 接口（保留）：detectResonance({ mode: 'ai' })——开放给玩家/用户自行判断是否需要 AI 介入（配置开关）。
 *   当前 AI 模式为占位（返回 rule 结果）；接入 AI 判定时在 mode==='ai' 分支实现。
 */

const NayiaEngine = require('./nayiaEngine');

// 共振加成常量（小量防失控——E3-3 建议：加成量级小）
const RESONANCE_BONUS = 0.1;

// 单卦名 → 八纯卦名（大运/命宫存单卦名如「艮」——getRelationBetweenHexagrams 需完整卦名）
const TRIGRAM_TO_PURE = { '乾': '乾为天', '坤': '坤为地', '震': '震为雷', '巽': '巽为风', '坎': '坎为水', '离': '离为火', '艮': '艮为山', '兑': '兑为泽' };
function toPureHexagram(name) { return (name || '').trim(); }
function resolveHexName(name) {
  const n = (name || '').trim();
  if (!n) return '';
  if (n.length === 1 || n.length === 2) return TRIGRAM_TO_PURE[n] || n;   // 单卦/简称 → 八纯卦
  return n;
}

/**
 * 零 AI 命盘共振检测：本命卦宫五行 vs 当前大运卦宫五行
 * @param {Object} opts - { hexagram: 本命卦名, mingPan: character.mingPan（含 daXian[0].hexagram） }
 * @returns {{ hit: Boolean, relation: String, bonus: Number, reason: String }}
 */
function detectRuleResonance({ hexagram, mingPan }) {
  if (!hexagram || !mingPan) return { hit: false, relation: '无数据', bonus: 0, reason: '缺命盘或卦象' };
  // 当前大运（daXian[0]——0-1000岁第一步；后续多步大运按年龄取——现取第一步）
  const daXian = Array.isArray(mingPan.daXian) ? mingPan.daXian[0] : null;
  const daXianHex = resolveHexName(daXian?.hexagram || mingPan.mingGong?.hexagram || '');
  if (!daXianHex) return { hit: false, relation: '无大运', bonus: 0, reason: '缺大运卦' };
  try {
    const relObj = NayiaEngine.getRelationBetweenHexagrams(resolveHexName(hexagram), daXianHex);
    // 返回结构：{ playerAsSelf, npcAsOther, elementA, elementB, palaceA, palaceB, summary }（2026-08-25 实测）
    const rel = typeof relObj === 'string' ? relObj : (relObj?.playerAsSelf || relObj?.npcAsOther || '');
    // 六亲视角（playerAsSelf=本命为「我」）：兄弟=同（比和）/ 子孙=我生（泄）/ 父母=生我（相生）→ 共振
    const hit = rel === '兄弟' || rel === '子孙' || rel === '父母';
    const bonus = hit ? RESONANCE_BONUS : 0;
    return { hit, relation: rel, bonus, reason: `本命${hexagram} vs 大运${daXianHex}（六亲：${rel}）` };
  } catch (e) {
    return { hit: false, relation: '推导失败', bonus: 0, reason: e.message };
  }
}

/**
 * 命盘共振检测（按模式分发）：
 *   mode='rule'（默认，零 AI——可复现）→ detectRuleResonance
 *   mode='ai'（AI 判断接口——玩家/用户自行决定是否启用；当前为占位返回 rule 结果）
 * @param {Object} opts - { hexagram, mingPan, mode = 'rule' }
 */
function detectResonance({ hexagram, mingPan, mode = 'rule' }) {
  if (mode === 'ai') {
    // 【AI 判断接口占位】2026-08-25 雷定音：保留 AI 介入口——玩家可配置 yaoReviewResonanceMode='ai'。
    // 接入方式：AI 看命盘+经历链判断共振与加成（凝练 prompt 扩展命盘段）——待玩家启用后实现。
    // 当前占位：返回规则结果（AI 模式未启用时行为与 rule 一致——fail-open 不降级）。
    return detectRuleResonance({ hexagram, mingPan });
  }
  return detectRuleResonance({ hexagram, mingPan });
}

module.exports = { detectResonance, detectRuleResonance, RESONANCE_BONUS };