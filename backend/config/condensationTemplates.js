/**
 * 观法凝练书叙事模板
 * Phase F · 凝练书
 *
 * 所有模板均为纯函数，不调用 AI。
 * 覆盖常见卦象组合，罕见组合 fallback 到通用模板。
 */

// ═══════════════════════════════════════════
// 先天卦叙事模板
// ═══════════════════════════════════════════

const CONGENITAL_TEMPLATES = {
  '火水未济': '你以离火之目入局，以坎水之心测人。你相信表面之下总有暗流，总在审视而非沉浸。',
  '水火既济': '你以坎水之智入局，以离火之目观世。你善于在混沌中寻序，在流动中定锚。',
  '雷水解': '你以震雷之力入局，以坎水之智破冰。你学会了用行动代替观望，用动势解开僵局。',
  '水雷屯': '你以坎水之深入局，以震雷之动破局。你总在暗处蓄力，待时机一到便雷霆万钧。',
  '乾为天': '你以乾天之势入局，正大而刚健。你总在寻找超越，总在望向更高处。',
  '坤为地': '你以坤地之德入局，厚德载物。你相信万物有其位，各安其分便是最深的秩序。',
  '坎为水': '你以坎水之深入局，行于险而不失其信。你在暗流中保持清醒，在深渊中仍见微光。',
  '离为火': '你以离火之明入局，照亮他人亦燃烧自己。你相信真相必须被看见，哪怕灼伤双眼。',
  '震为雷': '你以震雷之威入局，动而万物生。你的到来本身就是变革，你的选择总在打破僵局。',
  '巽为风': '你以巽风之柔入局，无形而无处不在。你善于借势，知道最持久的力量往往最不可见。',
  '艮为山': '你以艮山之止入局，知止而后有定。你不轻易行动，但每一步都踏在实处。',
  '兑为泽': '你以兑泽之悦入局，和而不同。你善于在差异中寻找共鸣，在冲突中建立连接。'
};

// ═══════════════════════════════════════════
// 偏移叙事模板（from → to）
// ═══════════════════════════════════════════

const SHIFT_TEMPLATES = {
  '火水未济→雷水解': '从一开始的审视试探，到逐渐以行动破冰。你学会了用「做」代替「看」。',
  '雷水解→火水未济': '从行动者的冲动，回归观者的审慎。你开始怀疑，并非所有僵局都需要被打破。',
  '火水未济→乾为天': '从审视者成长为领导者。你不再只是观察世界，而是开始定义它。',
  '乾为天→火水未济': '从宏大叙事回归细微之处。你发现，真正的力量有时藏在不被注意的暗流中。',
  '坤为地→震为雷': '从厚德载物到雷霆万钧。你学会了在适当的时候打破秩序，而非一味维持。',
  '震为雷→坤为地': '从变革者回归守护者。你发现，不是每个僵局都需要被打破。',
  '坎为水→离为火': '从暗流深处浮出水面。你学会了让自己的声音被听见，让自己的光芒被看见。',
  '离为火→坎为水': '从燃烧自己回归深沉静穆。你发现，有些真相不必被照亮，有些暗处自有其秩序。',
  '巽为风→艮为山': '从无形之动到有形之止。你找到了自己的锚点，不再随风漂泊。',
  '艮为山→巽为风': '从固守一隅到顺势而为。你学会了灵活，知道何时该坚持，何时该转身。'
};

// ═══════════════════════════════════════════
// 维度偏移叙事
// ═══════════════════════════════════════════

const DIMENSION_NAMES = {
  interventionDepth: '介入深度',
  emotionalExpression: '情感表达',
  timeOrientation: '时间取向',
  spaceOrientation: '空间取向'
};

const DIMENSION_SHIFT_NARRATIVES = {
  interventionDepth: {
    increase: '你越来越倾向于介入事件的核心，而非站在边缘观望。',
    decrease: '你学会了在适当的时候退后一步，让事情自行展开。'
  },
  emotionalExpression: {
    increase: '你的情感表达越来越直接，不再隐藏内心的波澜。',
    decrease: '你学会了克制与内敛，将波澜藏于深处。'
  },
  timeOrientation: {
    increase: '你越来越关注未来与可能，而非沉溺于过去的记忆。',
    decrease: '你越来越重视经验与传承，从过往中寻找答案。'
  },
  spaceOrientation: {
    increase: '你的视野越来越开阔，不再局限于眼前的方寸之地。',
    decrease: '你越来越专注于当下与近处，深耕自己的领域。'
  }
};

// ═══════════════════════════════════════════
// NPC 印象叙事模板
// ═══════════════════════════════════════════

const NPC_TEMPLATES = {
  // 玩家卦 × NPC 卦 → 叙事
  default: (playerHex, npcHex, npcName) => {
    return `你以${playerHex}之目观${npcName}之${npcHex}相。你们的相遇不是两个属性表的碰撞，而是两个象场的干涉。`;
  }
};

// ═══════════════════════════════════════════
// 通用 fallback 模板
// ═══════════════════════════════════════════

const FALLBACK = {
  congenital: (hexagramName) => `你以${hexagramName}之态入局，此卦之气质贯穿你的旅程。`,
  shift: (from, to) => `从「${from}」向「${to}」移动。你的观法发生了转变。`,
  moment: (dimension, from, to) => {
    const dimName = DIMENSION_NAMES[dimension] || '观法维度';
    return `${dimName}：从 ${from} 到 ${to}`;
  },
  npc: (playerHex, npcHex, npcName) => {
    return `你以${playerHex}之目观${npcName}之${npcHex}相。你们的相遇不是两个属性表的碰撞，而是两个象场的干涉。`;
  }
};

// ═══════════════════════════════════════════
// 模板引擎
// ═══════════════════════════════════════════

function generateCongenitalNarrative(hexagramName) {
  return CONGENITAL_TEMPLATES[hexagramName] || FALLBACK.congenital(hexagramName);
}

function generateShiftNarrative(from, to) {
  if (!from || !to || from === to) {
    return '你的观法在这段时间保持了稳定，未见显著偏移。';
  }
  const key = `${from}→${to}`;
  return SHIFT_TEMPLATES[key] || FALLBACK.shift(from, to);
}

function generateDimensionShiftNarrative(dimension, direction) {
  const dir = direction > 0 ? 'increase' : 'decrease';
  const map = DIMENSION_SHIFT_NARRATIVES[dimension];
  if (map && map[dir]) return map[dir];
  const dimName = DIMENSION_NAMES[dimension] || dimension;
  return direction > 0
    ? `你的${dimName}有所提升。`
    : `你的${dimName}有所下降。`;
}

function generateMomentSummary(dimension, from, to, context) {
  const dimName = DIMENSION_NAMES[dimension] || '观法维度';
  const base = `${dimName}偏移：从「${from}」到「${to}」`;
  return context ? `${base} —— ${context}` : base;
}

function generateNPCImpression(playerHex, npcHex, npcName) {
  return NPC_TEMPLATES.default(playerHex, npcHex, npcName);
}

module.exports = {
  CONGENITAL_TEMPLATES,
  SHIFT_TEMPLATES,
  DIMENSION_NAMES,
  DIMENSION_SHIFT_NARRATIVES,

  generateCongenitalNarrative,
  generateShiftNarrative,
  generateDimensionShiftNarrative,
  generateMomentSummary,
  generateNPCImpression
};
