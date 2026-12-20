/**
 * nayiaEngine.js — 纳甲六亲推导引擎 v1.0
 *
 * 核心定位：输入六线符号名，输出完整干支映射 + 关系类型 + 主客位 + 状态转换
 * 技术约束：Node.js 纯算法模块，无数据库操作，无运行时状态
 * 设计来源：Agent Task-2.3 纳甲六亲引擎设计文档
 *
 * 数据依赖：
 *   - trigram-core.js v2.0（NAYIA_MAP / WUXING_RELATION_MAP / SHI_YING_MAP /
 *     CHANGE_MAP / EIGHT_TRIGRAMS / EIGHT_PALACES）
 */

const {
  NAYIA_MAP,
  WUXING_RELATION_MAP,
  SHI_YING_MAP,
  CHANGE_MAP,
  EIGHT_TRIGRAMS,
  EIGHT_PALACES
} = require('../constants/trigram-core');

const Logger = require('../utils/logger');

// ═══════════════════════════════════════════
// 模块级常量：八卦 3-bit 编码（初爻=bit0）
// ═══════════════════════════════════════════
const TRIGRAM_CODE = {
  '乾': 0b111, // 7
  '兑': 0b011, // 3
  '离': 0b101, // 5
  '震': 0b001, // 1
  '巽': 0b110, // 6
  '坎': 0b010, // 2
  '艮': 0b100, // 4
  '坤': 0b000  // 0
};

const CODE_TO_TRIGRAM = {};
for (const [name, code] of Object.entries(TRIGRAM_CODE)) {
  CODE_TO_TRIGRAM[code] = name;
}

// ═══════════════════════════════════════════
// 模块级常量：地支 → 五行
// ═══════════════════════════════════════════
const BRANCH_TO_ELEMENT = {
  '子': '水', '丑': '土', '寅': '木', '卯': '木',
  '辰': '土', '巳': '火', '午': '火', '未': '土',
  '申': '金', '酉': '金', '戌': '土', '亥': '水'
};

// ═══════════════════════════════════════════
// 模块级常量：卦宫 → 五行
// ═══════════════════════════════════════════
const PALACE_WUXING = {
  '乾宫': '金', '兑宫': '金',
  '震宫': '木', '巽宫': '木',
  '坎宫': '水',
  '离宫': '火',
  '坤宫': '土', '艮宫': '土'
};

// ═══════════════════════════════════════════
// 模块级常量：五行矩阵（"我"的视角）
// ═══════════════════════════════════════════
// 从 WUXING_RELATION_MAP 转换：
//   WUXING_RELATION_MAP[主体][客体] = 六亲
//   转换为 WUXING_MATRIX[self] = { 同, 生, 被生, 克, 被克 }
const WUXING_MATRIX = {};
for (const [self, relations] of Object.entries(WUXING_RELATION_MAP)) {
  const entry = {};
  for (const [target, relation] of Object.entries(relations)) {
    if (relation === '兄弟') entry.同 = target;
    else if (relation === '子孙') entry.生 = target;
    else if (relation === '父母') entry.被生 = target;
    else if (relation === '妻财') entry.克 = target;
    else if (relation === '官鬼') entry.被克 = target;
  }
  WUXING_MATRIX[self] = entry;
}

// ═══════════════════════════════════════════
// 预计算表 1：TRIGRAM_BASE_DATA（八卦基础数据）
// ═══════════════════════════════════════════
const TRIGRAM_BASE_DATA = {};
for (const [trigramName, nayiaLines] of Object.entries(NAYIA_MAP)) {
  const info = EIGHT_TRIGRAMS[trigramName];
  const branchSeq = nayiaLines.map(l => l.stemBranch.slice(1));
  const innerStem = nayiaLines[0].stemBranch[0];
  // 父母卦乾坤内外异干，六子卦内外同干
  let outerStem;
  if (trigramName === '乾') outerStem = '壬';
  else if (trigramName === '坤') outerStem = '癸';
  else outerStem = innerStem;

  TRIGRAM_BASE_DATA[trigramName] = {
    name: trigramName,
    element: info.element,
    symbol: TRIGRAM_CODE[trigramName].toString(2).padStart(3, '0'),
    innerStem,
    outerStem,
    branchSequence: branchSeq
  };
}

// ═══════════════════════════════════════════
// 预计算表 2~7：64卦相关映射
// ═══════════════════════════════════════════
const HEXAGRAM_TO_TRIGRAMS = {};
const HEXAGRAM_TO_LINES = {};
const HEXAGRAM_TO_PALACE = {};
const HEXAGRAM_TO_SHI = {};
const CHANGE_TABLE = {};
const HEX_TO_INDEX = {};
const INDEX_TO_HEX = {};

const PALACE_NAMES = ['乾宫', '震宫', '坎宫', '艮宫', '坤宫', '巽宫', '离宫', '兑宫'];

for (let i = 0; i < EIGHT_PALACES.length; i++) {
  const h = EIGHT_PALACES[i];

  // 2. 上下卦分解
  HEXAGRAM_TO_TRIGRAMS[h.name] = { upper: h.upper, lower: h.lower };

  // 3. 所属宫
  HEXAGRAM_TO_PALACE[h.name] = PALACE_NAMES[Math.floor(i / 8)];

  // 4. 世位/世数（从 SHI_YING_MAP 转换，1-based → 0-based）
  const shiEntry = SHI_YING_MAP[h.name];
  HEXAGRAM_TO_SHI[h.name] = {
    shiWei: shiEntry.shi - 1,
    shiShu: h.type
  };

  // 5. 六爻数组 + 编码映射
  const upperCode = TRIGRAM_CODE[h.upper];
  const lowerCode = TRIGRAM_CODE[h.lower];
  const code = (upperCode << 3) | lowerCode;
  const lines = [];
  for (let b = 0; b < 6; b++) {
    lines.push((code >> b) & 1);
  }
  HEXAGRAM_TO_LINES[h.name] = lines;
  HEX_TO_INDEX[h.name] = code;
  INDEX_TO_HEX[code] = h.name;

  // 6. 变卦表（从 CHANGE_MAP 数组 → 对象格式）
  const changes = CHANGE_MAP[h.name];
  CHANGE_TABLE[h.name] = {};
  for (let y = 0; y < 6; y++) {
    CHANGE_TABLE[h.name][y] = changes[y];
  }
}

// ═══════════════════════════════════════════
// 兼容层：卦名别名映射
// ═══════════════════════════════════════════
// 历史遗留：早期使用 '火水未济'，后统一为 '水火未济'（上离下坎）。
// 为兼容前端/测试中大量 '火水未济' 引用，在入口做透明转换。
// ⚠️ 跨模块约束：此处的别名映射必须与以下数据结构的键名保持一致：
//   - YAO_TEXTS（trigram-core.js）— 已同步补充 '水火未济' 别名
//   - HEXAGRAM_TEXTS（trigram-core.js）— 已双键并存
// 如果未来修改此映射方向，必须同步更新 YAO_TEXTS 的键名。
// ★★TD-20260928-HEXFIX（NAMESHAPE Ⅰ 档）：入口归一——**64 卦短名 → canonical 全名**
// 病：本引擎内部一律按 64 卦**全名**查表——`HEXAGRAM_TO_TRIGRAMS`/`_PALACE`/`_SHI`/`_LINES`/`CHANGE_TABLE`
//     等 6 张表的键**源自 `EIGHT_PALACES`**（本文件 `:119-153` 由 `h.name` 生成），**不是**由本别名表派生；
//     而世界侧 6 条同源入口一路传**短名**（`celestialEngine` 的 `composite.hexagram` = '姤' 等）
//     ⇒ `deriveHexagram` 静默 `null`（生产 1829 次）。修法 = **只把入口那一处归一**：
//     ★本别名表的职责 = **把外部各种写法（64 短名 / '火水未济'）归一成 `EIGHT_PALACES` 的键（全名）**，
//     *不回写存储*：短名仍是合法表键 + 合法白名单成员（令 §二.3）。
//
// ★同源关系：下表 64 条**逐条同源于** `celestialEngine.js:134-199 HEXAGRAM_64_INFO.alias`
//   （全仓唯一映射源：键 = 短名，值 = 全名）。
//   ★**唯一例外 = `未济`**：其在 `HEXAGRAM_64_INFO` 里的 alias 值是 `'火水未济'`（传统取名次序），
//   而本仓 canonical / 表键是 `'水火未济'`（`EIGHT_PALACES` = `{upper:'离', lower:'坎'}`）
//   ⇒ 本表**直接写 canonical**。
//   ★为什么不能照抄 `'未济': '火水未济'`：`_resolveHexagramName` **只走一跳**
//   （`return HEXAGRAM_NAME_ALIASES[name] || name`），而 `deriveHexagram` 的 `HEXAGRAM_TO_PALACE`
//   只吃一跳结果 ⇒ 写成 `火水未济` 则 `deriveHexagram('未济')` 仍返回 `null`（实测 63/64，
//   红的就是 `未济`；见令 §3.2 / P1 阻断 B1）。
//
// ★同步纪律（**何时必须两处同批改**）——下列任一发生，本表与映射源必须同批改并复跑锚 A1：
//   ① `celestialEngine.js` 的 `HEXAGRAM_64_INFO` 增删卦、或改某条 `alias` 值；
//   ② `constants/trigram-core.js` 的 `EIGHT_PALACES`（= 表键 / 全名权威）改名；
//   ③ `celestialEngine.js` 的 `HEXAGRAM_64` 2D 表（短名来源）改名。
//   锚 A1 = 64 短名逐个 `deriveHexagram` ⇒ 非 null 且 `hexagram === 对应全名`（令 §五 A1）。
const HEXAGRAM_NAME_ALIASES = {
  // ── ① 64 短名 → canonical 全名（顺序同 HEXAGRAM_64_INFO.order 1~64）──
  '乾': '乾为天', '坤': '坤为地', '屯': '水雷屯', '蒙': '山水蒙',
  '需': '水天需', '讼': '天水讼', '师': '地水师', '比': '水地比',
  '小畜': '风天小畜', '履': '天泽履', '泰': '地天泰', '否': '天地否',
  '同人': '天火同人', '大有': '火天大有', '谦': '地山谦', '豫': '雷地豫',
  '随': '泽雷随', '蛊': '山风蛊', '临': '地泽临', '观': '风地观',
  '噬嗑': '火雷噬嗑', '贲': '山火贲', '剥': '山地剥', '复': '地雷复',
  '无妄': '天雷无妄', '大畜': '山天大畜', '颐': '山雷颐', '大过': '泽风大过',
  '坎': '坎为水', '离': '离为火', '咸': '泽山咸', '恒': '雷风恒',
  '遁': '天山遁', '大壮': '雷天大壮', '晋': '火地晋', '明夷': '地火明夷',
  '家人': '风火家人', '睽': '火泽睽', '蹇': '水山蹇', '解': '雷水解',
  '损': '山泽损', '益': '风雷益', '夬': '泽天夬', '姤': '天风姤',
  '萃': '泽地萃', '升': '地风升', '困': '泽水困', '井': '水风井',
  '革': '泽火革', '鼎': '火风鼎', '震': '震为雷', '艮': '艮为山',
  '渐': '风山渐', '归妹': '雷泽归妹', '丰': '雷火丰', '旅': '火山旅',
  '巽': '巽为风', '兑': '兑为泽', '涣': '风水涣', '节': '水泽节',
  '中孚': '风泽中孚', '小过': '雷山小过', '既济': '水火既济',
  '未济': '水火未济',  // ★canonical（映射源 alias 值为 '火水未济'·此处**不照抄**）
  // ── ② 历史别名（保留）：早期 '火水未济' → canonical '水火未济' ──
  '火水未济': '水火未济'
};

function _resolveHexagramName(name) {
  if (!name || typeof name !== 'string') return name;
  return HEXAGRAM_NAME_ALIASES[name] || name;
}

// ═══════════════════════════════════════════
// 辅助函数：getTrigrams
// ═══════════════════════════════════════════
function getTrigrams(hexagramName) {
  hexagramName = _resolveHexagramName(hexagramName);
  const entry = HEXAGRAM_TO_TRIGRAMS[hexagramName];
  if (!entry) return null;
  const upper = TRIGRAM_BASE_DATA[entry.upper];
  const lower = TRIGRAM_BASE_DATA[entry.lower];
  if (!upper || !lower) return null;
  return {
    upper: { name: upper.name, element: upper.element, symbol: upper.symbol },
    lower: { name: lower.name, element: lower.element, symbol: lower.symbol }
  };
}

// ═══════════════════════════════════════════
// 辅助函数：getNayia（内外卦干支拼接）
// ═══════════════════════════════════════════
function getNayia(upperTrigram, lowerTrigram) {
  const upper = TRIGRAM_BASE_DATA[upperTrigram];
  const lower = TRIGRAM_BASE_DATA[lowerTrigram];
  if (!upper || !lower) return null;
  const result = new Array(6);
  // 内卦三爻（线位 0~2）：取下卦纳甲
  for (let pos = 0; pos <= 2; pos++) {
    result[pos] = lower.innerStem + lower.branchSequence[pos];
  }
  // 外卦三爻（线位 3~5）：取上卦纳甲
  for (let pos = 3; pos <= 5; pos++) {
    result[pos] = upper.outerStem + upper.branchSequence[pos];
  }
  return result;
}

// ═══════════════════════════════════════════
// 辅助函数：getShiYing（世应定位）
// ═══════════════════════════════════════════
function getShiYing(hexagramName) {
  hexagramName = _resolveHexagramName(hexagramName);
  const entry = HEXAGRAM_TO_SHI[hexagramName];
  if (!entry) return null;
  return {
    hostLine: entry.shiWei,
    guestLine: (entry.shiWei + 3) % 6,
    shiShu: entry.shiShu
  };
}

// ═══════════════════════════════════════════
// 辅助函数：getLiuQin（六亲推导）
// ═══════════════════════════════════════════
function getLiuQin(lineElement, palaceElement) {
  const rel = WUXING_MATRIX[palaceElement];
  if (!rel) return null;
  if (lineElement === rel.同) return '兄弟';
  if (lineElement === rel.被生) return '父母';
  if (lineElement === rel.生) return '子孙';
  if (lineElement === rel.被克) return '官鬼';
  if (lineElement === rel.克) return '妻财';
  return null;
}

// ═══════════════════════════════════════════
// 辅助函数：getChangedHexagram（单线位变卦）
// ═══════════════════════════════════════════
function getChangedHexagram(hexagramName, lineIndex) {
  if (!Number.isInteger(lineIndex) || lineIndex < 0 || lineIndex > 5) return null;
  const table = CHANGE_TABLE[hexagramName];
  if (!table) return null;
  return table[lineIndex];
}

// ═══════════════════════════════════════════
// 核心函数：deriveHexagram
// ═══════════════════════════════════════════
function deriveHexagram(hexagramName) {
  try {
    if (!hexagramName || typeof hexagramName !== 'string') {
      Logger.warn('[NayiaEngine] deriveHexagram 非法卦名', { hexagramName });
      return null;
    }
    hexagramName = _resolveHexagramName(hexagramName);

    const trigrams = getTrigrams(hexagramName);
    if (!trigrams) {
      Logger.warn('[NayiaEngine] deriveHexagram 无法解析上下卦', { hexagramName });
      return null;
    }

    const nayia = getNayia(trigrams.upper.name, trigrams.lower.name);
    if (!nayia) {
      Logger.warn('[NayiaEngine] deriveHexagram 无法推导纳甲', { hexagramName, trigrams });
      return null;
    }

    const shiYing = getShiYing(hexagramName);
    if (!shiYing) {
      Logger.warn('[NayiaEngine] deriveHexagram 无法定位世应', { hexagramName });
      return null;
    }

    const palace = HEXAGRAM_TO_PALACE[hexagramName];
    const palaceElement = PALACE_WUXING[palace];
    if (!palaceElement) {
      Logger.warn('[NayiaEngine] deriveHexagram 无法获取卦宫五行', { hexagramName, palace });
      return null;
    }
    const originalLines = HEXAGRAM_TO_LINES[hexagramName];
    if (!originalLines) {
      Logger.warn('[NayiaEngine] deriveHexagram 无法获取卦爻数组', { hexagramName });
      return null;
    }

    const lines = [];
    for (let i = 0; i < 6; i++) {
      const stemBranch = nayia[i];
      const branch = stemBranch.slice(1);
      const lineElement = BRANCH_TO_ELEMENT[branch];
      const relation = getLiuQin(lineElement, palaceElement);
      const changedHex = getChangedHexagram(hexagramName, i);
      const originalValue = originalLines[i];

      lines.push({
        position: ['初', '二', '三', '四', '五', '上'][i],
        value: originalValue,
        stemBranch,
        element: lineElement,
        relation: relation || '',
        isHost: i === shiYing.hostLine,
        isGuest: i === shiYing.guestLine,
        changing: {
          newValue: originalValue ^ 1,
          newHexagram: changedHex,
          changedLine: i
        }
      });
    }

    return {
      hexagram: hexagramName,
      trigrams,
      // I1: canonical 卦宫五行出口。baseElement 是 legacy 字段（旧义=upper/空），
      // 不得把本值写回 baseElement；消费者改读 palaceElement。
      palace,
      palaceElement,
      lines,
      hostLine: shiYing.hostLine,
      guestLine: shiYing.guestLine,
      changedHexagram: ''  // 多线位翻转预留，当前版本留空
    };
  } catch (err) {
    Logger.error('[NayiaEngine] deriveHexagram 异常', err, { hexagramName });
    return null;
  }
}

// ═══════════════════════════════════════════
// 新增：getRelationBetweenHexagrams（两卦六亲缘相）
// ═══════════════════════════════════════════

/**
 * 计算两卦之间的六亲缘相关系
 * 以卦A为"我"，卦B为"他"，用卦宫五行推导六亲。
 *
 * @param {String} hexA - 卦A名称（玩家卦）
 * @param {String} hexB - 卦B名称（NPC卦/场景卦）
 * @returns {Object|null} { playerAsSelf, npcAsOther, elementA, elementB, palaceA, palaceB, summary }
 */
function getRelationBetweenHexagrams(hexA, hexB) {
  try {
    if (!hexA || !hexB || typeof hexA !== 'string' || typeof hexB !== 'string') {
      Logger.warn('[NayiaEngine] getRelationBetweenHexagrams 非法参数', { hexA, hexB });
      return null;
    }

    hexA = _resolveHexagramName(hexA);
    hexB = _resolveHexagramName(hexB);

    const infoA = deriveHexagram(hexA);
    const infoB = deriveHexagram(hexB);
    if (!infoA || !infoB) {
      Logger.warn('[NayiaEngine] getRelationBetweenHexagrams 无法推导卦象', { hexA, hexB });
      return null;
    }

    const palaceA = HEXAGRAM_TO_PALACE[hexA];
    const palaceB = HEXAGRAM_TO_PALACE[hexB];
    const elementA = PALACE_WUXING[palaceA];
    const elementB = PALACE_WUXING[palaceB];

    if (!elementA || !elementB) {
      Logger.warn('[NayiaEngine] getRelationBetweenHexagrams 无法获取卦宫五行', { hexA, hexB, palaceA, palaceB });
      return null;
    }

    // A视B：以A的卦宫五行为"我"
    const playerAsSelf = WUXING_RELATION_MAP[elementA]?.[elementB] || '未知';
    // B视A：以B的卦宫五行为"我"
    const npcAsOther   = WUXING_RELATION_MAP[elementB]?.[elementA] || '未知';

    return {
      playerAsSelf,
      npcAsOther,
      elementA,
      elementB,
      palaceA,
      palaceB,
      summary: `${hexA}（${palaceA}·${elementA}）视${hexB}为${playerAsSelf}；`
             + `${hexB}（${palaceB}·${elementB}）视${hexA}为${npcAsOther}`
    };
  } catch (err) {
    Logger.error('[NayiaEngine] getRelationBetweenHexagrams 异常', err, { hexA, hexB });
    return null;
  }
}

// ═══════════════════════════════════════════
// 初始化校验
// ═══════════════════════════════════════════
function init() {
  const errors = [];
  let tablesLoaded = 0;

  const checks = [
    { name: 'HEXAGRAM_TO_TRIGRAMS', count: 64, obj: HEXAGRAM_TO_TRIGRAMS },
    { name: 'HEXAGRAM_TO_PALACE', count: 64, obj: HEXAGRAM_TO_PALACE },
    { name: 'PALACE_WUXING', count: 8, obj: PALACE_WUXING },
    { name: 'HEXAGRAM_TO_SHI', count: 64, obj: HEXAGRAM_TO_SHI },
    { name: 'HEXAGRAM_TO_LINES', count: 64, obj: HEXAGRAM_TO_LINES },
    { name: 'CHANGE_TABLE', count: 64, obj: CHANGE_TABLE }
  ];

  for (const c of checks) {
    const actual = Object.keys(c.obj).length;
    if (actual !== c.count) {
      errors.push(`${c.name}: 期望${c.count}条，实际${actual}条`);
    } else {
      tablesLoaded++;
    }
  }

  // CHANGE_TABLE 内层校验
  if (tablesLoaded >= 6) {
    for (const [hexName, lineMap] of Object.entries(CHANGE_TABLE)) {
      for (let i = 0; i < 6; i++) {
        if (lineMap[i] === undefined) {
          errors.push(`CHANGE_TABLE["${hexName}"]: 缺少线位${i}`);
        }
      }
    }
  }

  // HEXAGRAM_TO_LINES 值域校验
  if (tablesLoaded >= 6) {
    for (const [hexName, lines] of Object.entries(HEXAGRAM_TO_LINES)) {
      if (!Array.isArray(lines) || lines.length !== 6) {
        errors.push(`HEXAGRAM_TO_LINES["${hexName}"]: 数组长度非法`);
      }
      for (let i = 0; i < 6; i++) {
        if (lines[i] !== 0 && lines[i] !== 1) {
          errors.push(`HEXAGRAM_TO_LINES["${hexName}"][${i}]: 非法值${lines[i]}`);
        }
      }
    }
  }

  // 交叉一致性：变卦名须存在于卦名集合
  if (tablesLoaded >= 6 && errors.length === 0) {
    const allHexagrams = new Set(Object.keys(HEXAGRAM_TO_PALACE));
    for (const lineMap of Object.values(CHANGE_TABLE)) {
      for (let i = 0; i < 6; i++) {
        if (!allHexagrams.has(lineMap[i])) {
          errors.push(`CHANGE_TABLE指向未知卦: "${lineMap[i]}"`);
        }
      }
    }
  }

  return { ok: errors.length === 0, tablesLoaded, errors };
}

// 模块加载时自动执行校验
const INIT_RESULT = init();
if (!INIT_RESULT.ok) {
  Logger.error('[NayiaEngine] 初始化校验失败', { errors: INIT_RESULT.errors });
}

// ═══════════════════════════════════════════
// 模块导出
// ═══════════════════════════════════════════
// TD-YAOENGINE-E2（2026-08-21 雷定音）：64 卦名清单导出——
// houtianStateEngine.nameFromLines 跨临界基线反查（lines→卦名）的全表来源
function listHexagramNames() {
  return Object.keys(HEXAGRAM_TO_TRIGRAMS);
}

module.exports = {
  deriveHexagram,
  getTrigrams,
  getNayia,
  getShiYing,
  getLiuQin,
  getChangedHexagram,
  getRelationBetweenHexagrams,
  listHexagramNames,
  init,
  INIT_RESULT
};
