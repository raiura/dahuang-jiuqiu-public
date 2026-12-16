/**
 * trigram-core.js — 象数共享数据层（唯一 truth source）
 *
 * 职责：
 *   - 消除 hexagramDeriver.js / sceneHexagramDeriver.js / celestialEngine.js 中的重复定义
 *   - 八卦基础表统一五行属性（element=五行，wuxingNature=自然属性）
 *   - 64卦卦辞表去重合并
 *
 * 版本：v2.0
 * 日期：2026-05-19
 * 关联：
 *   - 后端象数层补全修改方案 v1.0 / Phase 0
 *   - backend/services/hexagramDeriver.js（已重构引用本模块）
 *   - backend/services/sceneHexagramDeriver.js（已重构引用本模块）
 */

// ═══════════════════════════════════════════
// 第一部分：八卦基础表（去重合并 + 五行校正）
// ═══════════════════════════════════════════
// element    → 五行属性（金/木/水/火/土），供旺衰/纳甲/生克计算使用
// wuxingNature → 自然属性（天/地/雷/风/水/火/山/泽），供卦名解析/展示使用
// nature     → 卦德（健/顺/动/入/陷/丽/止/说），供观法推导使用

const EIGHT_TRIGRAMS = {
  '乾': {
    symbol: '☰',
    element: '金',        // ← 从 '天' 校正为五行 '金'
    wuxingNature: '天',   // ← 保留原自然属性，供卦名解析
    nature: '健',
    direction: '西北',
    season: '秋冬间',
    primordialNumber: 1
  },
  '坤': {
    symbol: '☷',
    element: '土',        // ← 从 '地' 校正为五行 '土'
    wuxingNature: '地',
    nature: '顺',
    direction: '西南',
    season: '夏秋间',
    primordialNumber: 8
  },
  '震': {
    symbol: '☳',
    element: '木',        // ← 从 '雷' 校正为五行 '木'
    wuxingNature: '雷',
    nature: '动',
    direction: '东',
    season: '春',
    primordialNumber: 4
  },
  '巽': {
    symbol: '☴',
    element: '木',        // ← 从 '风' 校正为五行 '木'
    wuxingNature: '风',
    nature: '入',
    direction: '东南',
    season: '春夏间',
    primordialNumber: 5
  },
  '坎': {
    symbol: '☵',
    element: '水',        // ← 坎本就属水，不变
    wuxingNature: '水',
    nature: '陷',
    direction: '北',
    season: '冬',
    primordialNumber: 6
  },
  '离': {
    symbol: '☲',
    element: '火',        // ← 离本就属火，不变
    wuxingNature: '火',
    nature: '丽',
    direction: '南',
    season: '夏',
    primordialNumber: 3
  },
  '艮': {
    symbol: '☶',
    element: '土',        // ← 从 '山' 校正为五行 '土'
    wuxingNature: '山',
    nature: '止',
    direction: '东北',
    season: '冬春间',
    primordialNumber: 7
  },
  '兑': {
    symbol: '☱',
    element: '金',        // ← 从 '泽' 校正为五行 '金'
    wuxingNature: '泽',
    nature: '说',
    direction: '西',
    season: '秋',
    primordialNumber: 2
  }
};

// ═══════════════════════════════════════════
// 第二部分：64卦卦辞表（去重合并）
// ═══════════════════════════════════════════
// 合并来源：
//   - hexagramDeriver.js（条目最全，含别名映射）
//   - sceneHexagramDeriver.js（primordialNumber 语义为64卦序数，但此处保留 hexagramDeriver.js 语义以兼容现有代码）
//
// primordialNumber 语义说明：
//   - 八纯卦：八卦先天序数（1~8）
//   - 组合卦：上卦先天序数（与 hexagramDeriver.js 原有行为一致）
//   - 如需标准64卦序数，请使用 celestialEngine.js 的 HEXAGRAM_64_INFO

const HEXAGRAM_TEXTS = {
  // === 八纯卦 ===
  '乾为天': { original: '乾，元亨利贞。', primordialNumber: 1, shaoYongPosition: '南方·夏·午' },
  '坤为地': { original: '坤，元亨，利牝马之贞。君子有攸往，先迷后得主，利。西南得朋，东北丧朋。安贞吉。', primordialNumber: 8, shaoYongPosition: '北方·冬·子' },
  '坎为水': { original: '习坎，有孚，维心亨，行有尚。', primordialNumber: 6, shaoYongPosition: '北方·冬·子夜' },
  '离为火': { original: '离，利贞，亨。畜牝牛，吉。', primordialNumber: 3, shaoYongPosition: '南方·夏·午' },
  '震为雷': { original: '震，亨。震来虩虩，笑言哑哑。震惊百里，不丧匕鬯。', primordialNumber: 4, shaoYongPosition: '东方·春·卯' },
  '艮为山': { original: '艮其背，不获其身；行其庭，不见其人。无咎。', primordialNumber: 7, shaoYongPosition: '东北·冬春' },
  '巽为风': { original: '巽，小亨。利有攸往，利见大人。', primordialNumber: 5, shaoYongPosition: '东南·春夏' },
  '兑为泽': { original: '兑，亨。利贞。', primordialNumber: 2, shaoYongPosition: '西方·秋·酉' },

  // === 常用组合卦 ===
  '雷水解': { original: '解，利西南。无所往，其来复吉。有攸往，夙吉。', primordialNumber: 4, shaoYongPosition: '东方·春' },
  '水火未济': { original: '未济，亨。小狐汔济，濡其尾，无攸利。', primordialNumber: 3, shaoYongPosition: '南方·夏' },
  // 【兼容别名】'火水未济' 与 '水火未济' 指同一卦（上离下坎）。
  // 保留双键以兼容历史引用（前端/测试/HEXAGRAM_LOOKUP），数据同源。
  '火水未济': { original: '未济，亨。小狐汔济，濡其尾，无攸利。', primordialNumber: 3, shaoYongPosition: '南方·夏' },
  '地水师': { original: '师，贞，丈人吉，无咎。', primordialNumber: 8, shaoYongPosition: '北方·冬' },
  '水天需': { original: '需，有孚，光亨，贞吉。利涉大川。', primordialNumber: 6, shaoYongPosition: '北方·冬' },
  '水风井': { original: '井，改邑不改井，无丧无得。往来井井，汔至亦未繘井，羸其瓶，凶。', primordialNumber: 6, shaoYongPosition: '北方·冬' },
  '水山蹇': { original: '蹇，利西南，不利东北。利见大人，贞吉。', primordialNumber: 6, shaoYongPosition: '北方·冬' },
  '水泽节': { original: '节，亨。苦节不可贞。', primordialNumber: 6, shaoYongPosition: '北方·冬' },
  '水雷屯': { original: '屯，元亨利贞，勿用有攸往，利建侯。', primordialNumber: 6, shaoYongPosition: '北方·冬' },
  '水火既济': { original: '既济，亨，小利贞，初吉终乱。', primordialNumber: 6, shaoYongPosition: '北方·冬' },
  '水地比': { original: '比，吉。原筮元永贞，无咎。不宁方来，后夫凶。', primordialNumber: 6, shaoYongPosition: '北方·冬' },
  '火地晋': { original: '晋，康侯用锡马蕃庶，昼日三接。', primordialNumber: 3, shaoYongPosition: '南方·夏' },
  '火雷噬嗑': { original: '噬嗑，亨。利用狱。', primordialNumber: 3, shaoYongPosition: '南方·夏' },
  '地火明夷': { original: '明夷，利艰贞。', primordialNumber: 8, shaoYongPosition: '北方·冬' },
  '火天大有': { original: '大有，元亨。', primordialNumber: 3, shaoYongPosition: '南方·夏' },
  '天地否': { original: '否之匪人，不利君子贞。大往小来。', primordialNumber: 1, shaoYongPosition: '南方·夏' },
  '地天泰': { original: '泰，小往大来，吉亨。', primordialNumber: 8, shaoYongPosition: '北方·冬' },
  '雷地豫': { original: '豫，利建侯行师。', primordialNumber: 4, shaoYongPosition: '东方·春' },
  '火山旅': { original: '旅，小亨。旅贞吉。', primordialNumber: 3, shaoYongPosition: '南方·夏' },
  '火风鼎': { original: '鼎，元吉，亨。', primordialNumber: 3, shaoYongPosition: '南方·夏' },
  '火泽睽': { original: '睽，小事吉。', primordialNumber: 3, shaoYongPosition: '南方·夏' },
  '山地剥': { original: '剥，不利有攸往。', primordialNumber: 7, shaoYongPosition: '东北·冬春' },
  '山天大畜': { original: '大畜，利贞。不家食，吉。利涉大川。', primordialNumber: 7, shaoYongPosition: '东北·冬春' },
  '山水蒙': { original: '蒙，亨。匪我求童蒙，童蒙求我。初筮告，再三渎，渎则不告。利贞。', primordialNumber: 7, shaoYongPosition: '东北·冬春' },
  '山火贲': { original: '贲，亨。小利有攸往。', primordialNumber: 7, shaoYongPosition: '东北·冬春' },
  '风天小畜': { original: '小畜，亨。密云不雨，自我西郊。', primordialNumber: 5, shaoYongPosition: '东南·春夏' },
  '风地观': { original: '观，盥而不荐，有孚颙若。', primordialNumber: 5, shaoYongPosition: '东南·春夏' },
  '风水涣': { original: '涣，亨。王假有庙，利涉大川，利贞。', primordialNumber: 5, shaoYongPosition: '东南·春夏' },
  '风火家人': { original: '家人，利女贞。', primordialNumber: 5, shaoYongPosition: '东南·春夏' },
  '泽天夬': { original: '夬，扬于王庭，孚号有厉。告自邑，不利即戎。利有攸往。', primordialNumber: 2, shaoYongPosition: '西方·秋' },
  '泽地萃': { original: '萃，亨。王假有庙，利见大人，亨，利贞。用大牲吉，利有攸往。', primordialNumber: 2, shaoYongPosition: '西方·秋' },
  '泽水困': { original: '困，亨，贞，大人吉，无咎。有言不信。', primordialNumber: 2, shaoYongPosition: '西方·秋' },
  '泽火革': { original: '革，巳日乃孚。元亨利贞，悔亡。', primordialNumber: 2, shaoYongPosition: '西方·秋' },

  // === 新增 32 组合卦（别名映射） ===
  '震乾': { original: '大壮，利贞。', primordialNumber: 4, shaoYongPosition: '东方·春' },
  '雷天大壮': { original: '大壮，利贞。', primordialNumber: 4, shaoYongPosition: '东方·春' },
  '震离': { original: '丰，亨。王假之，勿忧，宜日中。', primordialNumber: 4, shaoYongPosition: '东方·春' },
  '雷火丰': { original: '丰，亨。王假之，勿忧，宜日中。', primordialNumber: 4, shaoYongPosition: '东方·春' },
  '震艮': { original: '小过，亨，利贞。可小事，不可大事。飞鸟遗之音，不宜上，宜下。', primordialNumber: 4, shaoYongPosition: '东方·春' },
  '雷山小过': { original: '小过，亨，利贞。可小事，不可大事。飞鸟遗之音，不宜上，宜下。', primordialNumber: 4, shaoYongPosition: '东方·春' },
  '震巽': { original: '恒，亨，无咎，利贞。利有攸往。', primordialNumber: 4, shaoYongPosition: '东方·春' },
  '雷风恒': { original: '恒，亨，无咎，利贞。利有攸往。', primordialNumber: 4, shaoYongPosition: '东方·春' },
  '震兑': { original: '归妹，征凶，无攸利。', primordialNumber: 4, shaoYongPosition: '东方·春' },
  '雷泽归妹': { original: '归妹，征凶，无攸利。', primordialNumber: 4, shaoYongPosition: '东方·春' },
  '艮震': { original: '颐，贞吉。观颐，自求口实。', primordialNumber: 7, shaoYongPosition: '东北·冬春' },
  '山雷颐': { original: '颐，贞吉。观颐，自求口实。', primordialNumber: 7, shaoYongPosition: '东北·冬春' },
  '艮巽': { original: '蛊，元亨。利涉大川，先甲三日，后甲三日。', primordialNumber: 7, shaoYongPosition: '东北·冬春' },
  '山风蛊': { original: '蛊，元亨。利涉大川，先甲三日，后甲三日。', primordialNumber: 7, shaoYongPosition: '东北·冬春' },
  '艮兑': { original: '损，有孚。元吉，无咎，可贞，利有攸往。', primordialNumber: 7, shaoYongPosition: '东北·冬春' },
  '山泽损': { original: '损，有孚。元吉，无咎，可贞，利有攸往。', primordialNumber: 7, shaoYongPosition: '东北·冬春' },
  '巽震': { original: '益，利有攸往，利涉大川。', primordialNumber: 5, shaoYongPosition: '东南·春夏' },
  '风雷益': { original: '益，利有攸往，利涉大川。', primordialNumber: 5, shaoYongPosition: '东南·春夏' },
  '巽艮': { original: '渐，女归吉，利贞。', primordialNumber: 5, shaoYongPosition: '东南·春夏' },
  '风山渐': { original: '渐，女归吉，利贞。', primordialNumber: 5, shaoYongPosition: '东南·春夏' },
  '巽兑': { original: '中孚，豚鱼吉。利涉大川，利贞。', primordialNumber: 5, shaoYongPosition: '东南·春夏' },
  '风泽中孚': { original: '中孚，豚鱼吉。利涉大川，利贞。', primordialNumber: 5, shaoYongPosition: '东南·春夏' },
  '兑震': { original: '随，元亨利贞，无咎。', primordialNumber: 2, shaoYongPosition: '西方·秋' },
  '泽雷随': { original: '随，元亨利贞，无咎。', primordialNumber: 2, shaoYongPosition: '西方·秋' },
  '兑艮': { original: '咸，亨，利贞。取女吉。', primordialNumber: 2, shaoYongPosition: '西方·秋' },
  '泽山咸': { original: '咸，亨，利贞。取女吉。', primordialNumber: 2, shaoYongPosition: '西方·秋' },
  '兑巽': { original: '大过，栋桡。利有攸往，亨。', primordialNumber: 2, shaoYongPosition: '西方·秋' },
  '泽风大过': { original: '大过，栋桡。利有攸往，亨。', primordialNumber: 2, shaoYongPosition: '西方·秋' },
  '乾震': { original: '无妄，元亨利贞。其匪正有眚，不利有攸往。', primordialNumber: 1, shaoYongPosition: '南方·夏' },
  '天雷无妄': { original: '无妄，元亨利贞。其匪正有眚，不利有攸往。', primordialNumber: 1, shaoYongPosition: '南方·夏' },
  '乾坎': { original: '讼，有孚窒惕，中吉，终凶。利见大人，不利涉大川。', primordialNumber: 1, shaoYongPosition: '南方·夏' },
  '天水讼': { original: '讼，有孚窒惕，中吉，终凶。利见大人，不利涉大川。', primordialNumber: 1, shaoYongPosition: '南方·夏' },
  '乾艮': { original: '遁，亨。小利贞。', primordialNumber: 1, shaoYongPosition: '南方·夏' },
  '天山遁': { original: '遁，亨。小利贞。', primordialNumber: 1, shaoYongPosition: '南方·夏' },
  '乾巽': { original: '姤，女壮，勿用取女。', primordialNumber: 1, shaoYongPosition: '南方·夏' },
  '天风姤': { original: '姤，女壮，勿用取女。', primordialNumber: 1, shaoYongPosition: '南方·夏' },
  '乾离': { original: '同人于野，亨。利涉大川，利君子贞。', primordialNumber: 1, shaoYongPosition: '南方·夏' },
  '天火同人': { original: '同人于野，亨。利涉大川，利君子贞。', primordialNumber: 1, shaoYongPosition: '南方·夏' },
  '乾兑': { original: '履虎尾，不咥人，亨。', primordialNumber: 1, shaoYongPosition: '南方·夏' },
  '天泽履': { original: '履虎尾，不咥人，亨。', primordialNumber: 1, shaoYongPosition: '南方·夏' },
  '坤震': { original: '复，亨。出入无疾，朋来无咎。反复其道，七日来复，利有攸往。', primordialNumber: 8, shaoYongPosition: '北方·冬' },
  '地雷复': { original: '复，亨。出入无疾，朋来无咎。反复其道，七日来复，利有攸往。', primordialNumber: 8, shaoYongPosition: '北方·冬' },
  '坤坎': { original: '师，贞，丈人吉，无咎。', primordialNumber: 8, shaoYongPosition: '北方·冬' },
  '坤艮': { original: '谦，亨。君子有终。', primordialNumber: 8, shaoYongPosition: '北方·冬' },
  '地山谦': { original: '谦，亨。君子有终。', primordialNumber: 8, shaoYongPosition: '北方·冬' },
  '坤巽': { original: '升，元亨。用见大人，勿恤，南征吉。', primordialNumber: 8, shaoYongPosition: '北方·冬' },
  '地风升': { original: '升，元亨。用见大人，勿恤，南征吉。', primordialNumber: 8, shaoYongPosition: '北方·冬' },
  '坤兑': { original: '临，元亨利贞。至于八月有凶。', primordialNumber: 8, shaoYongPosition: '北方·冬' },
  '地泽临': { original: '临，元亨利贞。至于八月有凶。', primordialNumber: 8, shaoYongPosition: '北方·冬' }
};

// ═══════════════════════════════════════════
// 第三部分：辅助工具函数
// ═══════════════════════════════════════════

/**
 * 构建自然属性 → 八卦名 的映射
 * 用于解析卦名中的自然属性字（如"天风姤"中的"天"→"乾"）
 */
function buildNatureToTrigramMap() {
  const map = {};
  for (const [trigram, info] of Object.entries(EIGHT_TRIGRAMS)) {
    map[info.wuxingNature] = trigram;
  }
  return map;
}

/**
 * 构建五行属性 → 八卦名数组 的映射
 * 用于旺衰/纳甲/生克计算
 */
function buildElementToTrigramMap() {
  const map = {};
  for (const [trigram, info] of Object.entries(EIGHT_TRIGRAMS)) {
    const el = info.element;
    if (!map[el]) map[el] = [];
    map[el].push(trigram);
  }
  return map;
}


// ═══════════════════════════════════════════
// 第四部分：纳甲映射表（京房纳甲法）
// ═══════════════════════════════════════════
// 总计：8卦 × 6位 = 48条记录
// 每条：{ position: '初/二/三/四/五/上', stemBranch: '干支', element: '五行', relation: '六亲' }

'use strict';

const NAYIA_MAP = {
  // ---------------------------------------------------------------------------
  // 乾☰（天）—— 所属元素：金
  // 内卦：甲子（子水）、甲寅（寅木）、甲辰（辰土）
  // 外卦：壬午（午火）、壬申（申金）、壬戌（戌土）
  // ---------------------------------------------------------------------------
  '乾': [
    { position: '初', stemBranch: '甲子', element: '水', relation: '子孙' },
    { position: '二', stemBranch: '甲寅', element: '木', relation: '妻财' },
    { position: '三', stemBranch: '甲辰', element: '土', relation: '父母' },
    { position: '四', stemBranch: '壬午', element: '火', relation: '官鬼' },
    { position: '五', stemBranch: '壬申', element: '金', relation: '兄弟' },
    { position: '上', stemBranch: '壬戌', element: '土', relation: '父母' },
  ],

  // ---------------------------------------------------------------------------
  // 兑☱（泽）—— 所属元素：金
  // 与乾卦相同：内卦甲子、甲寅、甲辰；外卦壬午、壬申、壬戌（同属金宫）
  // ---------------------------------------------------------------------------
  '兑': [
    { position: '初', stemBranch: '甲子', element: '水', relation: '子孙' },
    { position: '二', stemBranch: '甲寅', element: '木', relation: '妻财' },
    { position: '三', stemBranch: '甲辰', element: '土', relation: '父母' },
    { position: '四', stemBranch: '壬午', element: '火', relation: '官鬼' },
    { position: '五', stemBranch: '壬申', element: '金', relation: '兄弟' },
    { position: '上', stemBranch: '壬戌', element: '土', relation: '父母' },
  ],

  // ---------------------------------------------------------------------------
  // 离☲（火）—— 所属元素：火
  // 内卦：己卯（卯木）、己丑（丑土）、己亥（亥水）
  // 外卦：己酉（酉金）、己未（未土）、己巳（巳火）
  // ---------------------------------------------------------------------------
  '离': [
    { position: '初', stemBranch: '己卯', element: '木', relation: '父母' },
    { position: '二', stemBranch: '己丑', element: '土', relation: '子孙' },
    { position: '三', stemBranch: '己亥', element: '水', relation: '官鬼' },
    { position: '四', stemBranch: '己酉', element: '金', relation: '妻财' },
    { position: '五', stemBranch: '己未', element: '土', relation: '子孙' },
    { position: '上', stemBranch: '己巳', element: '火', relation: '兄弟' },
  ],

  // ---------------------------------------------------------------------------
  // 震☳（雷）—— 所属元素：木
  // 内卦：庚子（子水）、庚寅（寅木）、庚辰（辰土）
  // 外卦：庚午（午火）、庚申（申金）、庚戌（戌土）
  // ---------------------------------------------------------------------------
  '震': [
    { position: '初', stemBranch: '庚子', element: '水', relation: '父母' },
    { position: '二', stemBranch: '庚寅', element: '木', relation: '兄弟' },
    { position: '三', stemBranch: '庚辰', element: '土', relation: '妻财' },
    { position: '四', stemBranch: '庚午', element: '火', relation: '子孙' },
    { position: '五', stemBranch: '庚申', element: '金', relation: '官鬼' },
    { position: '上', stemBranch: '庚戌', element: '土', relation: '妻财' },
  ],

  // ---------------------------------------------------------------------------
  // 巽☴（风）—— 所属元素：木
  // 内卦：辛丑（丑土）、辛亥（亥水）、辛酉（酉金）
  // 外卦：辛未（未土）、辛巳（巳火）、辛卯（卯木）
  // ---------------------------------------------------------------------------
  '巽': [
    { position: '初', stemBranch: '辛丑', element: '土', relation: '妻财' },
    { position: '二', stemBranch: '辛亥', element: '水', relation: '父母' },
    { position: '三', stemBranch: '辛酉', element: '金', relation: '官鬼' },
    { position: '四', stemBranch: '辛未', element: '土', relation: '妻财' },
    { position: '五', stemBranch: '辛巳', element: '火', relation: '子孙' },
    { position: '上', stemBranch: '辛卯', element: '木', relation: '兄弟' },
  ],

  // ---------------------------------------------------------------------------
  // 坎☵（水）—— 所属元素：水
  // 内卦：戊寅（寅木）、戊辰（辰土）、戊午（午火）
  // 外卦：戊申（申金）、戊戌（戌土）、戊子（子水）
  // ---------------------------------------------------------------------------
  '坎': [
    { position: '初', stemBranch: '戊寅', element: '木', relation: '子孙' },
    { position: '二', stemBranch: '戊辰', element: '土', relation: '官鬼' },
    { position: '三', stemBranch: '戊午', element: '火', relation: '妻财' },
    { position: '四', stemBranch: '戊申', element: '金', relation: '父母' },
    { position: '五', stemBranch: '戊戌', element: '土', relation: '官鬼' },
    { position: '上', stemBranch: '戊子', element: '水', relation: '兄弟' },
  ],

  // ---------------------------------------------------------------------------
  // 艮☶（山）—— 所属元素：土
  // 内卦：丙辰（辰土）、丙午（午火）、丙申（申金）
  // 外卦：丙戌（戌土）、丙子（子水）、丙寅（寅木）
  // ---------------------------------------------------------------------------
  '艮': [
    { position: '初', stemBranch: '丙辰', element: '土', relation: '兄弟' },
    { position: '二', stemBranch: '丙午', element: '火', relation: '父母' },
    { position: '三', stemBranch: '丙申', element: '金', relation: '子孙' },
    { position: '四', stemBranch: '丙戌', element: '土', relation: '兄弟' },
    { position: '五', stemBranch: '丙子', element: '水', relation: '妻财' },
    { position: '上', stemBranch: '丙寅', element: '木', relation: '官鬼' },
  ],

  // ---------------------------------------------------------------------------
  // 坤☷（地）—— 所属元素：土
  // 内卦：乙未（未土）、乙巳（巳火）、乙卯（卯木）
  // 外卦：癸丑（丑土）、癸亥（亥水）、癸酉（酉金）
  // ---------------------------------------------------------------------------
  '坤': [
    { position: '初', stemBranch: '乙未', element: '土', relation: '兄弟' },
    { position: '二', stemBranch: '乙巳', element: '火', relation: '父母' },
    { position: '三', stemBranch: '乙卯', element: '木', relation: '官鬼' },
    { position: '四', stemBranch: '癸丑', element: '土', relation: '兄弟' },
    { position: '五', stemBranch: '癸亥', element: '水', relation: '妻财' },
    { position: '上', stemBranch: '癸酉', element: '金', relation: '子孙' },
  ],
};

// ═══════════════════════════════════════════
// 第五部分：五行矩阵 + 六亲推导
// ═══════════════════════════════════════════

// ─────────────────────────────────────────────────────────────
// 格式A：互动方向矩阵（给定主体元素，返回各方向的元素集合）
// 使用场景: 需要按方向（生我/我生/克我/我克/同我）查询时
// 例如: "金元素的'克我'方向有哪些元素？" → WUXING_MATRIX['金']['克我'] → ['火']
// ─────────────────────────────────────────────────────────────
const WUXING_MATRIX = {
  '金': {
    '生我': ['土'],      // 土生金 → 生我者为父母
    '我生': ['水'],      // 金生水 → 我生者为子孙
    '克我': ['火'],      // 火克金 → 克我者为官鬼
    '我克': ['木'],      // 金克木 → 我克者为妻财
    '同我': ['金'],      // 金同金 → 同我者为兄弟
    // 六亲映射: 主体元素(金)与其他元素的关系类型
    'relationMap': {
      '金': '兄弟',   // 同我
      '木': '妻财',   // 我克
      '水': '子孙',   // 我生
      '火': '官鬼',   // 克我
      '土': '父母',   // 生我
    }
  },
  '木': {
    '生我': ['水'],      // 水生木 → 生我者为父母
    '我生': ['火'],      // 木生火 → 我生者为子孙
    '克我': ['金'],      // 金克木 → 克我者为官鬼
    '我克': ['土'],      // 木克土 → 我克者为妻财
    '同我': ['木'],      // 木同木 → 同我者为兄弟
    // 六亲映射: 主体元素(木)与其他元素的关系类型
    'relationMap': {
      '金': '官鬼',   // 克我
      '木': '兄弟',   // 同我
      '水': '父母',   // 生我
      '火': '子孙',   // 我生
      '土': '妻财',   // 我克
    }
  },
  '水': {
    '生我': ['金'],      // 金生水 → 生我者为父母
    '我生': ['木'],      // 水生木 → 我生者为子孙
    '克我': ['土'],      // 土克水 → 克我者为官鬼
    '我克': ['火'],      // 水克火 → 我克者为妻财
    '同我': ['水'],      // 水同水 → 同我者为兄弟
    // 六亲映射: 主体元素(水)与其他元素的关系类型
    'relationMap': {
      '金': '父母',   // 生我
      '木': '子孙',   // 我生
      '水': '兄弟',   // 同我
      '火': '妻财',   // 我克
      '土': '官鬼',   // 克我
    }
  },
  '火': {
    '生我': ['木'],      // 木生火 → 生我者为父母
    '我生': ['土'],      // 火生土 → 我生者为子孙
    '克我': ['水'],      // 水克火 → 克我者为官鬼
    '我克': ['金'],      // 火克金 → 我克者为妻财
    '同我': ['火'],      // 火同火 → 同我者为兄弟
    // 六亲映射: 主体元素(火)与其他元素的关系类型
    'relationMap': {
      '金': '妻财',   // 我克
      '木': '父母',   // 生我
      '水': '官鬼',   // 克我
      '火': '兄弟',   // 同我
      '土': '子孙',   // 我生
    }
  },
  '土': {
    '生我': ['火'],      // 火生土 → 生我者为父母
    '我生': ['金'],      // 土生金 → 我生者为子孙
    '克我': ['木'],      // 木克土 → 克我者为官鬼
    '我克': ['水'],      // 土克水 → 我克者为妻财
    '同我': ['土'],      // 土同土 → 同我者为兄弟
    // 六亲映射: 主体元素(土)与其他元素的关系类型
    'relationMap': {
      '金': '子孙',   // 我生
      '木': '官鬼',   // 克我
      '水': '妻财',   // 我克
      '火': '父母',   // 生我
      '土': '兄弟',   // 同我
    }
  }
};

// ─────────────────────────────────────────────────────────────
// 格式B：关系类型推导表（给定主体元素和客体元素，直接返回六亲关系）
// 使用场景: 已知两个元素，快速查表获取它们的关系类型
// 例如: 主体="金"，客体="木" → WUXING_RELATION_MAP['金']['木'] → '妻财'
// ─────────────────────────────────────────────────────────────
const WUXING_RELATION_MAP = {
  // 主体元素 = 金
  '金': {
    '金': '兄弟',   // 金同金 → 兄弟
    '木': '妻财',   // 金克木 → 妻财
    '水': '子孙',   // 金生水 → 子孙
    '火': '官鬼',   // 火克金 → 官鬼
    '土': '父母',   // 土生金 → 父母
  },
  // 主体元素 = 木
  '木': {
    '金': '官鬼',   // 金克木 → 官鬼
    '木': '兄弟',   // 木同木 → 兄弟
    '水': '父母',   // 水生木 → 父母
    '火': '子孙',   // 木生火 → 子孙
    '土': '妻财',   // 木克土 → 妻财
  },
  // 主体元素 = 水
  '水': {
    '金': '父母',   // 金生水 → 父母
    '木': '子孙',   // 水生木 → 子孙
    '水': '兄弟',   // 水同水 → 兄弟
    '火': '妻财',   // 水克火 → 妻财
    '土': '官鬼',   // 土克水 → 官鬼
  },
  // 主体元素 = 火
  '火': {
    '金': '妻财',   // 火克金 → 妻财
    '木': '父母',   // 木生火 → 父母
    '水': '官鬼',   // 水克火 → 官鬼
    '火': '兄弟',   // 火同火 → 兄弟
    '土': '子孙',   // 火生土 → 子孙
  },
  // 主体元素 = 土
  '土': {
    '金': '子孙',   // 土生金 → 子孙
    '木': '官鬼',   // 木克土 → 官鬼
    '水': '妻财',   // 土克水 → 妻财
    '火': '父母',   // 火生土 → 父母
    '土': '兄弟',   // 土同土 → 兄弟
  }
};

// ─────────────────────────────────────────────────────────────

const LIUQIN_TYPES = {
  '父母': { direction: '生我', description: '生我者，如同父母之恩泽' },
  '子孙': { direction: '我生', description: '我生者，如同子孙之延续' },
  '官鬼': { direction: '克我', description: '克我者，如同官鬼之制约' },
  '妻财': { direction: '我克', description: '我克者，如同妻财之掌控' },
  '兄弟': { direction: '同我', description: '同我者，如同兄弟之比肩' },
};

const WUXING_ELEMENTS = ['金', '木', '水', '火', '土'];

// ═══════════════════════════════════════════
// 第六部分：384爻辞表
// ═══════════════════════════════════════════
// 键格式："卦名|线位"（线位：初、二、三、四、五、上）
// 30条已填原文，354条留空待后续迭代

const YAO_TEXTS = {

  // ============================================================
  // 上经 · 第 1卦: 乾为天
  // ============================================================
  '乾为天|初': { original: '潜龙勿用。', authorNote: '' },
  '乾为天|二': { original: '见龙在田，利见大人。', authorNote: '' },
  '乾为天|三': { original: '君子终日乾乾，夕惕若，厉无咎。', authorNote: '' },
  '乾为天|四': { original: '或跃在渊，无咎。', authorNote: '' },
  '乾为天|五': { original: '飞龙在天，利见大人。', authorNote: '' },
  '乾为天|上': { original: '亢龙有悔。', authorNote: '' },

  // ============================================================
  // 上经 · 第 2卦: 坤为地
  // ============================================================
  '坤为地|初': { original: '履霜，坚冰至。', authorNote: '' },
  '坤为地|二': { original: '直方大，不习无不利。', authorNote: '' },
  '坤为地|三': { original: '含章可贞。或从王事，无成有终。', authorNote: '' },
  '坤为地|四': { original: '括囊，无咎无誉。', authorNote: '' },
  '坤为地|五': { original: '黄裳，元吉。', authorNote: '' },
  '坤为地|上': { original: '龙战于野，其血玄黄。', authorNote: '' },

  // ============================================================
  // 上经 · 第 3卦: 水雷屯
  // ============================================================
  '水雷屯|初': { original: '磐桓，利居贞，利建侯。', authorNote: '' },
  '水雷屯|二': { original: '屯如邅如，乘马班如。匪寇婚媾，女子贞不字，十年乃字。', authorNote: '' },
  '水雷屯|三': { original: '即鹿无虞，惟入于林中。君子几，不如舍，往吝。', authorNote: '' },
  '水雷屯|四': { original: '乘马班如，求婚媾，往吉，无不利。', authorNote: '' },
  '水雷屯|五': { original: '屯其膏，小贞吉，大贞凶。', authorNote: '' },
  '水雷屯|上': { original: '乘马班如，泣血涟如。', authorNote: '' },

  // ============================================================
  // 上经 · 第 4卦: 山水蒙
  // ============================================================
  '山水蒙|初': { original: '发蒙，利用刑人，用说桎梏，以往吝。', authorNote: '' },
  '山水蒙|二': { original: '包蒙吉，纳妇吉，子克家。', authorNote: '' },
  '山水蒙|三': { original: '勿用取女，见金夫，不有躬，无攸利。', authorNote: '' },
  '山水蒙|四': { original: '困蒙，吝。', authorNote: '' },
  '山水蒙|五': { original: '童蒙，吉。', authorNote: '' },
  '山水蒙|上': { original: '击蒙，不利为寇，利御寇。', authorNote: '' },

  // ============================================================
  // 上经 · 第 5卦: 水天需
  // ============================================================
  '水天需|初': { original: '需于郊，利用恒，无咎。', authorNote: '' },
  '水天需|二': { original: '需于沙，小有言，终吉。', authorNote: '' },
  '水天需|三': { original: '需于泥，致寇至。', authorNote: '' },
  '水天需|四': { original: '需于血，出自穴。', authorNote: '' },
  '水天需|五': { original: '需于酒食，贞吉。', authorNote: '' },
  '水天需|上': { original: '入于穴，有不速之客三人来，敬之终吉。', authorNote: '' },

  // ============================================================
  // 上经 · 第 6卦: 天水讼
  // ============================================================
  '天水讼|初': { original: '不永所事，小有言，终吉。', authorNote: '' },
  '天水讼|二': { original: '不克讼，归而逋，其邑人三百户，无眚。', authorNote: '' },
  '天水讼|三': { original: '食旧德，贞厉，终吉。或从王事，无成。', authorNote: '' },
  '天水讼|四': { original: '不克讼，复即命，渝安贞，吉。', authorNote: '' },
  '天水讼|五': { original: '讼，元吉。', authorNote: '' },
  '天水讼|上': { original: '或锡之鞶带，终朝三褫之。', authorNote: '' },

  // ============================================================
  // 上经 · 第 7卦: 地水师
  // ============================================================
  '地水师|初': { original: '师出以律，否臧凶。', authorNote: '' },
  '地水师|二': { original: '在师中，吉，无咎，王三锡命。', authorNote: '' },
  '地水师|三': { original: '师或舆尸，凶。', authorNote: '' },
  '地水师|四': { original: '师左次，无咎。', authorNote: '' },
  '地水师|五': { original: '田有禽，利执言，无咎。长子帅师，弟子舆尸，贞凶。', authorNote: '' },
  '地水师|上': { original: '大君有命，开国承家，小人勿用。', authorNote: '' },

  // ============================================================
  // 上经 · 第 8卦: 水地比
  // ============================================================
  '水地比|初': { original: '有孚比之，无咎。有孚盈缶，终来有它，吉。', authorNote: '' },
  '水地比|二': { original: '比之自内，贞吉。', authorNote: '' },
  '水地比|三': { original: '比之匪人。', authorNote: '' },
  '水地比|四': { original: '外比之，贞吉。', authorNote: '' },
  '水地比|五': { original: '显比，王用三驱，失前禽。邑人不诫，吉。', authorNote: '' },
  '水地比|上': { original: '比之无首，凶。', authorNote: '' },

  // ============================================================
  // 上经 · 第 9卦: 风天小畜
  // ============================================================
  '风天小畜|初': { original: '复自道，何其咎，吉。', authorNote: '' },
  '风天小畜|二': { original: '牵复，吉。', authorNote: '' },
  '风天小畜|三': { original: '舆说辐，夫妻反目。', authorNote: '' },
  '风天小畜|四': { original: '有孚，血去惕出，无咎。', authorNote: '' },
  '风天小畜|五': { original: '有孚挛如，富以其邻。', authorNote: '' },
  '风天小畜|上': { original: '既雨既处，尚德载，妇贞厉。月几望，君子征凶。', authorNote: '' },

  // ============================================================
  // 上经 · 第10卦: 天泽履
  // ============================================================
  '天泽履|初': { original: '素履，往无咎。', authorNote: '' },
  '天泽履|二': { original: '履道坦坦，幽人贞吉。', authorNote: '' },
  '天泽履|三': { original: '眇能视，跛能履，履虎尾，咥人，凶。武人为于大君。', authorNote: '' },
  '天泽履|四': { original: '履虎尾，愬愬，终吉。', authorNote: '' },
  '天泽履|五': { original: '夬履，贞厉。', authorNote: '' },
  '天泽履|上': { original: '视履考祥，其旋元吉。', authorNote: '' },

  // ============================================================
  // 上经 · 第11卦: 地天泰
  // ============================================================
  '地天泰|初': { original: '拔茅茹，以其汇，征吉。', authorNote: '' },
  '地天泰|二': { original: '包荒，用冯河，不遐遗，朋亡，得尚于中行。', authorNote: '' },
  '地天泰|三': { original: '无平不陂，无往不复，艰贞无咎。勿恤其孚，于食有福。', authorNote: '' },
  '地天泰|四': { original: '翩翩，不富以其邻，不戒以孚。', authorNote: '' },
  '地天泰|五': { original: '帝乙归妹，以祉元吉。', authorNote: '' },
  '地天泰|上': { original: '城复于隍，勿用师。自邑告命，贞吝。', authorNote: '' },

  // ============================================================
  // 上经 · 第12卦: 天地否
  // ============================================================
  '天地否|初': { original: '拔茅茹，以其汇，贞吉，亨。', authorNote: '' },
  '天地否|二': { original: '包承，小人吉，大人否，亨。', authorNote: '' },
  '天地否|三': { original: '包羞。', authorNote: '' },
  '天地否|四': { original: '有命无咎，畴离祉。', authorNote: '' },
  '天地否|五': { original: '休否，大人吉。其亡其亡，系于苞桑。', authorNote: '' },
  '天地否|上': { original: '倾否，先否后喜。', authorNote: '' },

  // ============================================================
  // 上经 · 第13卦: 天火同人
  // ============================================================
  '天火同人|初': { original: '同人于门，无咎。', authorNote: '' },
  '天火同人|二': { original: '同人于宗，吝。', authorNote: '' },
  '天火同人|三': { original: '伏戎于莽，升其高陵，三岁不兴。', authorNote: '' },
  '天火同人|四': { original: '乘其墉，弗克攻，吉。', authorNote: '' },
  '天火同人|五': { original: '同人，先号咷而后笑。大师克相遇。', authorNote: '' },
  '天火同人|上': { original: '同人于郊，无悔。', authorNote: '' },

  // ============================================================
  // 上经 · 第14卦: 火天大有
  // ============================================================
  '火天大有|初': { original: '无交害，匪咎，艰则无咎。', authorNote: '' },
  '火天大有|二': { original: '大车以载，有攸往，无咎。', authorNote: '' },
  '火天大有|三': { original: '公用亨于天子，小人弗克。', authorNote: '' },
  '火天大有|四': { original: '匪其彭，无咎。', authorNote: '' },
  '火天大有|五': { original: '厥孚交如，威如，吉。', authorNote: '' },
  '火天大有|上': { original: '自天佑之，吉无不利。', authorNote: '' },

  // ============================================================
  // 上经 · 第15卦: 地山谦
  // ============================================================
  '地山谦|初': { original: '谦谦君子，用涉大川，吉。', authorNote: '' },
  '地山谦|二': { original: '鸣谦，贞吉。', authorNote: '' },
  '地山谦|三': { original: '劳谦，君子有终，吉。', authorNote: '' },
  '地山谦|四': { original: '无不利，撝谦。', authorNote: '' },
  '地山谦|五': { original: '不富以其邻，利用侵伐，无不利。', authorNote: '' },
  '地山谦|上': { original: '鸣谦，利用行师，征邑国。', authorNote: '' },

  // ============================================================
  // 上经 · 第16卦: 雷地豫
  // ============================================================
  '雷地豫|初': { original: '鸣豫，凶。', authorNote: '' },
  '雷地豫|二': { original: '介于石，不终日，贞吉。', authorNote: '' },
  '雷地豫|三': { original: '盱豫，悔。迟有悔。', authorNote: '' },
  '雷地豫|四': { original: '由豫，大有得。勿疑，朋盍簪。', authorNote: '' },
  '雷地豫|五': { original: '贞疾，恒不死。', authorNote: '' },
  '雷地豫|上': { original: '冥豫，成有渝，无咎。', authorNote: '' },

  // ============================================================
  // 上经 · 第17卦: 泽雷随
  // ============================================================
  '泽雷随|初': { original: '官有渝，贞吉。出门交有功。', authorNote: '' },
  '泽雷随|二': { original: '系小子，失丈夫。', authorNote: '' },
  '泽雷随|三': { original: '系丈夫，失小子。随有求得，利居贞。', authorNote: '' },
  '泽雷随|四': { original: '随有获，贞凶。有孚在道以明，何咎。', authorNote: '' },
  '泽雷随|五': { original: '孚于嘉，吉。', authorNote: '' },
  '泽雷随|上': { original: '拘系之，乃从维之。王用亨于西山。', authorNote: '' },

  // ============================================================
  // 上经 · 第18卦: 山风蛊
  // ============================================================
  '山风蛊|初': { original: '干父之蛊，有子，考无咎，厉终吉。', authorNote: '' },
  '山风蛊|二': { original: '干母之蛊，不可贞。', authorNote: '' },
  '山风蛊|三': { original: '干父之蛊，小有悔，无大咎。', authorNote: '' },
  '山风蛊|四': { original: '裕父之蛊，往见吝。', authorNote: '' },
  '山风蛊|五': { original: '干父之蛊，用誉。', authorNote: '' },
  '山风蛊|上': { original: '不事王侯，高尚其事。', authorNote: '' },

  // ============================================================
  // 上经 · 第19卦: 地泽临
  // ============================================================
  '地泽临|初': { original: '咸临，贞吉。', authorNote: '' },
  '地泽临|二': { original: '咸临，吉，无不利。', authorNote: '' },
  '地泽临|三': { original: '甘临，无攸利。既忧之，无咎。', authorNote: '' },
  '地泽临|四': { original: '至临，无咎。', authorNote: '' },
  '地泽临|五': { original: '知临，大君之宜，吉。', authorNote: '' },
  '地泽临|上': { original: '敦临，吉，无咎。', authorNote: '' },

  // ============================================================
  // 上经 · 第20卦: 风地观
  // ============================================================
  '风地观|初': { original: '童观，小人无咎，君子吝。', authorNote: '' },
  '风地观|二': { original: '窥观，利女贞。', authorNote: '' },
  '风地观|三': { original: '观我生，进退。', authorNote: '' },
  '风地观|四': { original: '观国之光，利用宾于王。', authorNote: '' },
  '风地观|五': { original: '观我生，君子无咎。', authorNote: '' },
  '风地观|上': { original: '观其生，君子无咎。', authorNote: '' },

  // ============================================================
  // 上经 · 第21卦: 火雷噬嗑
  // ============================================================
  '火雷噬嗑|初': { original: '屦校灭趾，无咎。', authorNote: '' },
  '火雷噬嗑|二': { original: '噬肤灭鼻，无咎。', authorNote: '' },
  '火雷噬嗑|三': { original: '噬腊肉，遇毒，小吝，无咎。', authorNote: '' },
  '火雷噬嗑|四': { original: '噬干胏，得金矢，利艰贞，吉。', authorNote: '' },
  '火雷噬嗑|五': { original: '噬干肉，得黄金，贞厉，无咎。', authorNote: '' },
  '火雷噬嗑|上': { original: '何校灭耳，凶。', authorNote: '' },

  // ============================================================
  // 上经 · 第22卦: 山火贲
  // ============================================================
  '山火贲|初': { original: '贲其趾，舍车而徒。', authorNote: '' },
  '山火贲|二': { original: '贲其须。', authorNote: '' },
  '山火贲|三': { original: '贲如濡如，永贞吉。', authorNote: '' },
  '山火贲|四': { original: '贲如皤如，白马翰如，匪寇婚媾。', authorNote: '' },
  '山火贲|五': { original: '贲于丘园，束帛戋戋，吝，终吉。', authorNote: '' },
  '山火贲|上': { original: '白贲，无咎。', authorNote: '' },

  // ============================================================
  // 上经 · 第23卦: 山地剥
  // ============================================================
  '山地剥|初': { original: '剥床以足，蔑贞凶。', authorNote: '' },
  '山地剥|二': { original: '剥床以辨，蔑贞凶。', authorNote: '' },
  '山地剥|三': { original: '剥之，无咎。', authorNote: '' },
  '山地剥|四': { original: '剥床以肤，凶。', authorNote: '' },
  '山地剥|五': { original: '贯鱼，以宫人宠，无不利。', authorNote: '' },
  '山地剥|上': { original: '硕果不食，君子得舆，小人剥庐。', authorNote: '' },

  // ============================================================
  // 上经 · 第24卦: 地雷复
  // ============================================================
  '地雷复|初': { original: '不远复，无祗悔，元吉。', authorNote: '' },
  '地雷复|二': { original: '休复，吉。', authorNote: '' },
  '地雷复|三': { original: '频复，厉无咎。', authorNote: '' },
  '地雷复|四': { original: '中行独复。', authorNote: '' },
  '地雷复|五': { original: '敦复，无悔。', authorNote: '' },
  '地雷复|上': { original: '迷复，凶，有灾眚。用行师，终有大败，以其国君，凶。至于十年不克征。', authorNote: '' },

  // ============================================================
  // 上经 · 第25卦: 天雷无妄
  // ============================================================
  '天雷无妄|初': { original: '无妄，往吉。', authorNote: '' },
  '天雷无妄|二': { original: '不耕获，不菑畲，则利有攸往。', authorNote: '' },
  '天雷无妄|三': { original: '无妄之灾，或系之牛，行人之得，邑人之灾。', authorNote: '' },
  '天雷无妄|四': { original: '可贞，无咎。', authorNote: '' },
  '天雷无妄|五': { original: '无妄之疾，勿药有喜。', authorNote: '' },
  '天雷无妄|上': { original: '无妄，行有眚，无攸利。', authorNote: '' },

  // ============================================================
  // 上经 · 第26卦: 山天大畜
  // ============================================================
  '山天大畜|初': { original: '有厉，利已。', authorNote: '' },
  '山天大畜|二': { original: '舆说輹。', authorNote: '' },
  '山天大畜|三': { original: '良马逐，利艰贞。曰闲舆卫，利有攸往。', authorNote: '' },
  '山天大畜|四': { original: '童牛之牿，元吉。', authorNote: '' },
  '山天大畜|五': { original: '豮豕之牙，吉。', authorNote: '' },
  '山天大畜|上': { original: '何天之衢，亨。', authorNote: '' },

  // ============================================================
  // 上经 · 第27卦: 山雷颐
  // ============================================================
  '山雷颐|初': { original: '舍尔灵龟，观我朵颐，凶。', authorNote: '' },
  '山雷颐|二': { original: '颠颐，拂经于丘颐，征凶。', authorNote: '' },
  '山雷颐|三': { original: '拂颐，贞凶，十年勿用，无攸利。', authorNote: '' },
  '山雷颐|四': { original: '颠颐，吉，虎视眈眈，其欲逐逐，无咎。', authorNote: '' },
  '山雷颐|五': { original: '拂经，居贞吉，不可涉大川。', authorNote: '' },
  '山雷颐|上': { original: '由颐，厉吉，利涉大川。', authorNote: '' },

  // ============================================================
  // 上经 · 第28卦: 泽风大过
  // ============================================================
  '泽风大过|初': { original: '藉用白茅，无咎。', authorNote: '' },
  '泽风大过|二': { original: '枯杨生稊，老夫得其女妻，无不利。', authorNote: '' },
  '泽风大过|三': { original: '栋桡，凶。', authorNote: '' },
  '泽风大过|四': { original: '栋隆，吉，有它吝。', authorNote: '' },
  '泽风大过|五': { original: '枯杨生华，老妇得其士夫，无咎无誉。', authorNote: '' },
  '泽风大过|上': { original: '过涉灭顶，凶，无咎。', authorNote: '' },

  // ============================================================
  // 上经 · 第29卦: 坎为水
  // ============================================================
  '坎为水|初': { original: '习坎，入于坎窞，凶。', authorNote: '' },
  '坎为水|二': { original: '坎有险，求小得。', authorNote: '' },
  '坎为水|三': { original: '来之坎坎，险且枕，入于坎窞，勿用。', authorNote: '' },
  '坎为水|四': { original: '樽酒簋贰，用缶，纳约自牖，终无咎。', authorNote: '' },
  '坎为水|五': { original: '坎不盈，祗既平，无咎。', authorNote: '' },
  '坎为水|上': { original: '系用徽纆，寘于丛棘，三岁不得，凶。', authorNote: '' },

  // ============================================================
  // 上经 · 第30卦: 离为火
  // ============================================================
  '离为火|初': { original: '履错然，敬之，无咎。', authorNote: '' },
  '离为火|二': { original: '黄离，元吉。', authorNote: '' },
  '离为火|三': { original: '日昃之离，不鼓缶而歌，则大耋之嗟，凶。', authorNote: '' },
  '离为火|四': { original: '突如其来如，焚如，死如，弃如。', authorNote: '' },
  '离为火|五': { original: '出涕沱若，戚嗟若，吉。', authorNote: '' },
  '离为火|上': { original: '王用出征，有嘉折首，获匪其丑，无咎。', authorNote: '' },

  // ============================================================
  // 下经 · 第31卦: 泽山咸
  // ============================================================
  '泽山咸|初': { original: '咸其拇。', authorNote: '' },
  '泽山咸|二': { original: '咸其腓，凶，居吉。', authorNote: '' },
  '泽山咸|三': { original: '咸其股，执其随，往吝。', authorNote: '' },
  '泽山咸|四': { original: '贞吉，悔亡，憧憧往来，朋从尔思。', authorNote: '' },
  '泽山咸|五': { original: '咸其脢，无悔。', authorNote: '' },
  '泽山咸|上': { original: '咸其辅，颊，舌。', authorNote: '' },

  // ============================================================
  // 下经 · 第32卦: 雷风恒
  // ============================================================
  '雷风恒|初': { original: '浚恒，贞凶，无攸利。', authorNote: '' },
  '雷风恒|二': { original: '悔亡。', authorNote: '' },
  '雷风恒|三': { original: '不恒其德，或承之羞，贞吝。', authorNote: '' },
  '雷风恒|四': { original: '田无禽。', authorNote: '' },
  '雷风恒|五': { original: '恒其德，贞，妇人吉，夫子凶。', authorNote: '' },
  '雷风恒|上': { original: '振恒，凶。', authorNote: '' },

  // ============================================================
  // 下经 · 第33卦: 天山遁
  // ============================================================
  '天山遁|初': { original: '遁尾，厉，勿用有攸往。', authorNote: '' },
  '天山遁|二': { original: '执之用黄牛之革，莫之胜说。', authorNote: '' },
  '天山遁|三': { original: '系遁，有疾厉，畜臣妾吉。', authorNote: '' },
  '天山遁|四': { original: '好遁，君子吉，小人否。', authorNote: '' },
  '天山遁|五': { original: '嘉遁，贞吉。', authorNote: '' },
  '天山遁|上': { original: '肥遁，无不利。', authorNote: '' },

  // ============================================================
  // 下经 · 第34卦: 雷天大壮
  // ============================================================
  '雷天大壮|初': { original: '壮于趾，征凶，有孚。', authorNote: '' },
  '雷天大壮|二': { original: '贞吉。', authorNote: '' },
  '雷天大壮|三': { original: '小人用壮，君子用罔，贞厉。羝羊触藩，羸其角。', authorNote: '' },
  '雷天大壮|四': { original: '贞吉，悔亡。藩决不羸，壮于大舆之輹。', authorNote: '' },
  '雷天大壮|五': { original: '丧羊于易，无悔。', authorNote: '' },
  '雷天大壮|上': { original: '羝羊触藩，不能退，不能遂，无攸利，艰则吉。', authorNote: '' },

  // ============================================================
  // 下经 · 第35卦: 火地晋
  // ============================================================
  '火地晋|初': { original: '晋如，摧如，贞吉。罔孚，裕无咎。', authorNote: '' },
  '火地晋|二': { original: '晋如，愁如，贞吉。受兹介福，于其王母。', authorNote: '' },
  '火地晋|三': { original: '众允，悔亡。', authorNote: '' },
  '火地晋|四': { original: '晋如鼫鼠，贞厉。', authorNote: '' },
  '火地晋|五': { original: '悔亡，失得勿恤，往吉，无不利。', authorNote: '' },
  '火地晋|上': { original: '晋其角，维用伐邑，厉吉无咎，贞吝。', authorNote: '' },

  // ============================================================
  // 下经 · 第36卦: 地火明夷
  // ============================================================
  '地火明夷|初': { original: '明夷于飞，垂其翼。君子于行，三日不食，有攸往，主人有言。', authorNote: '' },
  '地火明夷|二': { original: '明夷，夷于左股，用拯马壮，吉。', authorNote: '' },
  '地火明夷|三': { original: '明夷于南狩，得其大首，不可疾贞。', authorNote: '' },
  '地火明夷|四': { original: '入于左腹，获明夷之心，于出门庭。', authorNote: '' },
  '地火明夷|五': { original: '箕子之明夷，利贞。', authorNote: '' },
  '地火明夷|上': { original: '不明晦，初登于天，后入于地。', authorNote: '' },

  // ============================================================
  // 下经 · 第37卦: 风火家人
  // ============================================================
  '风火家人|初': { original: '闲有家，悔亡。', authorNote: '' },
  '风火家人|二': { original: '无攸遂，在中馈。', authorNote: '' },
  '风火家人|三': { original: '家人嗃嗃，悔厉吉，妇子嘻嘻，终吝。', authorNote: '' },
  '风火家人|四': { original: '富家，大吉。', authorNote: '' },
  '风火家人|五': { original: '王假有家，勿恤，吉。', authorNote: '' },
  '风火家人|上': { original: '有孚威如，终吉。', authorNote: '' },

  // ============================================================
  // 下经 · 第38卦: 火泽睽
  // ============================================================
  '火泽睽|初': { original: '悔亡，丧马勿逐，自复。见恶人，无咎。', authorNote: '' },
  '火泽睽|二': { original: '遇主于巷，无咎。', authorNote: '' },
  '火泽睽|三': { original: '见舆曳，其牛掣，其人天且劓，无初有终。', authorNote: '' },
  '火泽睽|四': { original: '睽孤，遇元夫，交孚，厉无咎。', authorNote: '' },
  '火泽睽|五': { original: '悔亡，厥宗噬肤，往何咎。', authorNote: '' },
  '火泽睽|上': { original: '睽孤，见豕负涂，载鬼一车，先张之弧，后说之弧，匪寇婚媾，往遇雨则吉。', authorNote: '' },

  // ============================================================
  // 下经 · 第39卦: 水山蹇
  // ============================================================
  '水山蹇|初': { original: '往蹇，来誉。', authorNote: '' },
  '水山蹇|二': { original: '王臣蹇蹇，匪躬之故。', authorNote: '' },
  '水山蹇|三': { original: '往蹇，来反。', authorNote: '' },
  '水山蹇|四': { original: '往蹇，来连。', authorNote: '' },
  '水山蹇|五': { original: '大蹇，朋来。', authorNote: '' },
  '水山蹇|上': { original: '往蹇，来硕，吉，利见大人。', authorNote: '' },

  // ============================================================
  // 下经 · 第40卦: 雷水解
  // ============================================================
  '雷水解|初': { original: '无咎。', authorNote: '' },
  '雷水解|二': { original: '田获三狐，得黄矢，贞吉。', authorNote: '' },
  '雷水解|三': { original: '负且乘，致寇至，贞吝。', authorNote: '' },
  '雷水解|四': { original: '解而拇，朋至斯孚。', authorNote: '' },
  '雷水解|五': { original: '君子维有解，吉，有孚于小人。', authorNote: '' },
  '雷水解|上': { original: '公用射隼于高墉之上，获之，无不利。', authorNote: '' },

  // ============================================================
  // 下经 · 第41卦: 山泽损
  // ============================================================
  '山泽损|初': { original: '已事遄往，无咎，酌损之。', authorNote: '' },
  '山泽损|二': { original: '利贞，征凶，弗损益之。', authorNote: '' },
  '山泽损|三': { original: '三人行，则损一人；一人行，则得其友。', authorNote: '' },
  '山泽损|四': { original: '损其疾，使遄有喜，无咎。', authorNote: '' },
  '山泽损|五': { original: '或益之十朋之龟，弗克违，元吉。', authorNote: '' },
  '山泽损|上': { original: '弗损益之，无咎，贞吉，利有攸往，得臣无家。', authorNote: '' },

  // ============================================================
  // 下经 · 第42卦: 风雷益
  // ============================================================
  '风雷益|初': { original: '利用为大作，元吉，无咎。', authorNote: '' },
  '风雷益|二': { original: '或益之十朋之龟，弗克违，永贞吉。王用享于帝，吉。', authorNote: '' },
  '风雷益|三': { original: '益之用凶事，无咎。有孚中行，告公用圭。', authorNote: '' },
  '风雷益|四': { original: '中行，告公从，利用为依迁国。', authorNote: '' },
  '风雷益|五': { original: '有孚惠心，勿问元吉。有孚惠我德。', authorNote: '' },
  '风雷益|上': { original: '莫益之，或击之，立心勿恒，凶。', authorNote: '' },

  // ============================================================
  // 下经 · 第43卦: 泽天夬
  // ============================================================
  '泽天夬|初': { original: '壮于前趾，往不胜为咎。', authorNote: '' },
  '泽天夬|二': { original: '惕号，莫夜有戎，勿恤。', authorNote: '' },
  '泽天夬|三': { original: '壮于頄，有凶。君子夬夬，独行遇雨，若濡有愠，无咎。', authorNote: '' },
  '泽天夬|四': { original: '臀无肤，其行次且。牵羊悔亡，闻言不信。', authorNote: '' },
  '泽天夬|五': { original: '苋陆夬夬，中行无咎。', authorNote: '' },
  '泽天夬|上': { original: '无号，终有凶。', authorNote: '' },

  // ============================================================
  // 下经 · 第44卦: 天风姤
  // ============================================================
  '天风姤|初': { original: '系于金柅，贞吉，有攸往，见凶，羸豕孚蹢躅。', authorNote: '' },
  '天风姤|二': { original: '包有鱼，无咎，不利宾。', authorNote: '' },
  '天风姤|三': { original: '臀无肤，其行次且，厉，无大咎。', authorNote: '' },
  '天风姤|四': { original: '包无鱼，起凶。', authorNote: '' },
  '天风姤|五': { original: '以杞包瓜，含章，有陨自天。', authorNote: '' },
  '天风姤|上': { original: '姤其角，吝，无咎。', authorNote: '' },

  // ============================================================
  // 下经 · 第45卦: 泽地萃
  // ============================================================
  '泽地萃|初': { original: '有孚不终，乃乱乃萃，若号，一握为笑，勿恤，往无咎。', authorNote: '' },
  '泽地萃|二': { original: '引吉，无咎，孚乃利用禴。', authorNote: '' },
  '泽地萃|三': { original: '萃如，嗟如，无攸利，往无咎，小吝。', authorNote: '' },
  '泽地萃|四': { original: '大吉，无咎。', authorNote: '' },
  '泽地萃|五': { original: '萃有位，无咎，匪孚，元永贞，悔亡。', authorNote: '' },
  '泽地萃|上': { original: '赍咨涕洟，无咎。', authorNote: '' },

  // ============================================================
  // 下经 · 第46卦: 地风升
  // ============================================================
  '地风升|初': { original: '允升，大吉。', authorNote: '' },
  '地风升|二': { original: '孚乃利用禴，无咎。', authorNote: '' },
  '地风升|三': { original: '升虚邑。', authorNote: '' },
  '地风升|四': { original: '王用亨于岐山，吉，无咎。', authorNote: '' },
  '地风升|五': { original: '贞吉，升阶。', authorNote: '' },
  '地风升|上': { original: '冥升，利于不息之贞。', authorNote: '' },

  // ============================================================
  // 下经 · 第47卦: 泽水困
  // ============================================================
  '泽水困|初': { original: '臀困于株木，入于幽谷，三岁不觌。', authorNote: '' },
  '泽水困|二': { original: '困于酒食，朱绂方来，利用享祀，征凶，无咎。', authorNote: '' },
  '泽水困|三': { original: '困于石，据于蒺藜，入于其宫，不见其妻，凶。', authorNote: '' },
  '泽水困|四': { original: '来徐徐，困于金车，吝，有终。', authorNote: '' },
  '泽水困|五': { original: '劓刖，困于赤绂，乃徐有说，利用祭祀。', authorNote: '' },
  '泽水困|上': { original: '困于葛藟，于臲卼，曰动悔。有悔，征吉。', authorNote: '' },

  // ============================================================
  // 下经 · 第48卦: 水风井
  // ============================================================
  '水风井|初': { original: '井泥不食，旧井无禽。', authorNote: '' },
  '水风井|二': { original: '井谷射鲋，瓮敝漏。', authorNote: '' },
  '水风井|三': { original: '井渫不食，为我心恻，可用汲，王明，并受其福。', authorNote: '' },
  '水风井|四': { original: '井甃，无咎。', authorNote: '' },
  '水风井|五': { original: '井洌，寒泉食。', authorNote: '' },
  '水风井|上': { original: '井收勿幕，有孚元吉。', authorNote: '' },

  // ============================================================
  // 下经 · 第49卦: 泽火革
  // ============================================================
  '泽火革|初': { original: '巩用黄牛之革。', authorNote: '' },
  '泽火革|二': { original: '己日乃革之，征吉，无咎。', authorNote: '' },
  '泽火革|三': { original: '征凶，贞厉。革言三就，有孚。', authorNote: '' },
  '泽火革|四': { original: '悔亡，有孚改命，吉。', authorNote: '' },
  '泽火革|五': { original: '大人虎变，未占有孚。', authorNote: '' },
  '泽火革|上': { original: '君子豹变，小人革面，征凶，居贞吉。', authorNote: '' },

  // ============================================================
  // 下经 · 第50卦: 火风鼎
  // ============================================================
  '火风鼎|初': { original: '鼎颠趾，利出否，得妾以其子，无咎。', authorNote: '' },
  '火风鼎|二': { original: '鼎有实，我仇有疾，不我能即，吉。', authorNote: '' },
  '火风鼎|三': { original: '鼎耳革，其行塞，雉膏不食，方雨亏悔，终吉。', authorNote: '' },
  '火风鼎|四': { original: '鼎折足，覆公餗，其形渥，凶。', authorNote: '' },
  '火风鼎|五': { original: '鼎黄耳，金铉，利贞。', authorNote: '' },
  '火风鼎|上': { original: '鼎玉铉，大吉，无不利。', authorNote: '' },

  // ============================================================
  // 下经 · 第51卦: 震为雷
  // ============================================================
  '震为雷|初': { original: '震来虩虩，后笑言哑哑，吉。', authorNote: '' },
  '震为雷|二': { original: '震来厉，亿丧贝，跻于九陵，勿逐，七日得。', authorNote: '' },
  '震为雷|三': { original: '震苏苏，震行无眚。', authorNote: '' },
  '震为雷|四': { original: '震遂泥。', authorNote: '' },
  '震为雷|五': { original: '震往来厉，亿无丧，有事。', authorNote: '' },
  '震为雷|上': { original: '震索索，视矍矍，征凶。震不于其躬，于其邻，无咎。婚媾有言。', authorNote: '' },

  // ============================================================
  // 下经 · 第52卦: 艮为山
  // ============================================================
  '艮为山|初': { original: '艮其趾，无咎，利永贞。', authorNote: '' },
  '艮为山|二': { original: '艮其腓，不拯其随，其心不快。', authorNote: '' },
  '艮为山|三': { original: '艮其限，列其夤，厉薰心。', authorNote: '' },
  '艮为山|四': { original: '艮其身，无咎。', authorNote: '' },
  '艮为山|五': { original: '艮其辅，言有序，悔亡。', authorNote: '' },
  '艮为山|上': { original: '敦艮，吉。', authorNote: '' },

  // ============================================================
  // 下经 · 第53卦: 风山渐
  // ============================================================
  '风山渐|初': { original: '鸿渐于干，小子厉，有言，无咎。', authorNote: '' },
  '风山渐|二': { original: '鸿渐于磐，饮食衎衎，吉。', authorNote: '' },
  '风山渐|三': { original: '鸿渐于陆，夫征不复，妇孕不育，凶，利御寇。', authorNote: '' },
  '风山渐|四': { original: '鸿渐于木，或得其桷，无咎。', authorNote: '' },
  '风山渐|五': { original: '鸿渐于陵，妇三岁不孕，终莫之胜，吉。', authorNote: '' },
  '风山渐|上': { original: '鸿渐于陆，其羽可用为仪，吉。', authorNote: '' },

  // ============================================================
  // 下经 · 第54卦: 雷泽归妹
  // ============================================================
  '雷泽归妹|初': { original: '归妹以娣，跛能履，征吉。', authorNote: '' },
  '雷泽归妹|二': { original: '眇能视，利幽人之贞。', authorNote: '' },
  '雷泽归妹|三': { original: '归妹以须，反归以娣。', authorNote: '' },
  '雷泽归妹|四': { original: '归妹愆期，迟归有时。', authorNote: '' },
  '雷泽归妹|五': { original: '帝乙归妹，其君之袂，不如其娣之袂良，月几望，吉。', authorNote: '' },
  '雷泽归妹|上': { original: '女承筐无实，士刲羊无血，无攸利。', authorNote: '' },

  // ============================================================
  // 下经 · 第55卦: 雷火丰
  // ============================================================
  '雷火丰|初': { original: '遇其配主，虽旬无咎，往有尚。', authorNote: '' },
  '雷火丰|二': { original: '丰其蔀，日中见斗，往得疑疾，有孚发若，吉。', authorNote: '' },
  '雷火丰|三': { original: '丰其沛，日中见沫，折其右肱，无咎。', authorNote: '' },
  '雷火丰|四': { original: '丰其蔀，日中见斗，遇其夷主，吉。', authorNote: '' },
  '雷火丰|五': { original: '来章，有庆誉，吉。', authorNote: '' },
  '雷火丰|上': { original: '丰其屋，蔀其家，窥其户，阒其无人，三岁不觌，凶。', authorNote: '' },

  // ============================================================
  // 下经 · 第56卦: 火山旅
  // ============================================================
  '火山旅|初': { original: '旅琐琐，斯其所取灾。', authorNote: '' },
  '火山旅|二': { original: '旅即次，怀其资，得童仆贞。', authorNote: '' },
  '火山旅|三': { original: '旅焚其次，丧其童仆，贞厉。', authorNote: '' },
  '火山旅|四': { original: '旅于处，得其资斧，我心不快。', authorNote: '' },
  '火山旅|五': { original: '射雉，一矢亡，终以誉命。', authorNote: '' },
  '火山旅|上': { original: '鸟焚其巢，旅人先笑后号咷。丧牛于易，凶。', authorNote: '' },

  // ============================================================
  // 下经 · 第57卦: 巽为风
  // ============================================================
  '巽为风|初': { original: '进退，利武人之贞。', authorNote: '' },
  '巽为风|二': { original: '巽在床下，用史巫纷若，吉，无咎。', authorNote: '' },
  '巽为风|三': { original: '频巽，吝。', authorNote: '' },
  '巽为风|四': { original: '悔亡，田获三品。', authorNote: '' },
  '巽为风|五': { original: '贞吉，悔亡，无不利。无初有终，先庚三日，后庚三日，吉。', authorNote: '' },
  '巽为风|上': { original: '巽在床下，丧其资斧，贞凶。', authorNote: '' },

  // ============================================================
  // 下经 · 第58卦: 兑为泽
  // ============================================================
  '兑为泽|初': { original: '和兑，吉。', authorNote: '' },
  '兑为泽|二': { original: '孚兑，吉，悔亡。', authorNote: '' },
  '兑为泽|三': { original: '来兑，凶。', authorNote: '' },
  '兑为泽|四': { original: '商兑，未宁，介疾有喜。', authorNote: '' },
  '兑为泽|五': { original: '孚于剥，有厉。', authorNote: '' },
  '兑为泽|上': { original: '引兑。', authorNote: '' },

  // ============================================================
  // 下经 · 第59卦: 风水涣
  // ============================================================
  '风水涣|初': { original: '用拯马壮，吉。', authorNote: '' },
  '风水涣|二': { original: '涣奔其机，悔亡。', authorNote: '' },
  '风水涣|三': { original: '涣其躬，无悔。', authorNote: '' },
  '风水涣|四': { original: '涣其群，元吉。涣有丘，匪夷所思。', authorNote: '' },
  '风水涣|五': { original: '涣汗其大号，涣王居，无咎。', authorNote: '' },
  '风水涣|上': { original: '涣其血，去逖出，无咎。', authorNote: '' },

  // ============================================================
  // 下经 · 第60卦: 水泽节
  // ============================================================
  '水泽节|初': { original: '不出户庭，无咎。', authorNote: '' },
  '水泽节|二': { original: '不出门庭，凶。', authorNote: '' },
  '水泽节|三': { original: '不节若，则嗟若，无咎。', authorNote: '' },
  '水泽节|四': { original: '安节，亨。', authorNote: '' },
  '水泽节|五': { original: '甘节，吉，往有尚。', authorNote: '' },
  '水泽节|上': { original: '苦节，贞凶，悔亡。', authorNote: '' },

  // ============================================================
  // 下经 · 第61卦: 风泽中孚
  // ============================================================
  '风泽中孚|初': { original: '虞吉，有他不燕。', authorNote: '' },
  '风泽中孚|二': { original: '鸣鹤在阴，其子和之，我有好爵，吾与尔靡之。', authorNote: '' },
  '风泽中孚|三': { original: '得敌，或鼓或罢，或泣或歌。', authorNote: '' },
  '风泽中孚|四': { original: '月几望，马匹亡，无咎。', authorNote: '' },
  '风泽中孚|五': { original: '有孚挛如，无咎。', authorNote: '' },
  '风泽中孚|上': { original: '翰音登于天，贞凶。', authorNote: '' },

  // ============================================================
  // 下经 · 第62卦: 雷山小过
  // ============================================================
  '雷山小过|初': { original: '飞鸟遗之音，不宜上，宜下，大吉。', authorNote: '' },
  '雷山小过|二': { original: '过其祖，遇其妣，不及其君，遇其臣，无咎。', authorNote: '' },
  '雷山小过|三': { original: '弗过防之，从或戕之，凶。', authorNote: '' },
  '雷山小过|四': { original: '无咎，弗过遇之。往厉必戒，勿用永贞。', authorNote: '' },
  '雷山小过|五': { original: '密云不雨，自我西郊，公弋取彼在穴。', authorNote: '' },
  '雷山小过|上': { original: '弗遇过之，飞鸟离之，凶，是谓灾眚。', authorNote: '' },

  // ============================================================
  // 下经 · 第63卦: 水火既济
  // ============================================================
  '水火既济|初': { original: '曳其轮，濡其尾，无咎。', authorNote: '' },
  '水火既济|二': { original: '妇丧其茀，勿逐，七日得。', authorNote: '' },
  '水火既济|三': { original: '高宗伐鬼方，三年克之，小人勿用。', authorNote: '' },
  '水火既济|四': { original: '繻有衣袽，终日戒。', authorNote: '' },
  '水火既济|五': { original: '东邻杀牛，不如西邻之禴祭，实受其福。', authorNote: '' },
  '水火既济|上': { original: '濡其首，厉。', authorNote: '' },

  // ============================================================
  // 下经 · 第64卦: 火水未济
  // ============================================================
  '火水未济|初': { original: '濡其尾，吝。', authorNote: '' },
  '火水未济|二': { original: '曳其轮，贞吉。', authorNote: '' },
  '火水未济|三': { original: '未济，征凶，利涉大川。', authorNote: '' },
  '火水未济|四': { original: '贞吉，悔亡，震用伐鬼方，三年有赏于大国。', authorNote: '' },
  '火水未济|五': { original: '贞吉，无悔，君子之光，有孚，吉。', authorNote: '' },
  '火水未济|上': { original: '有孚于饮酒，无咎，濡其首，有孚失是。', authorNote: '' },

  // ═══════════════════════════════════════════════════════════
  // 【命名兼容】水火未济 / 火水未济 别名映射
  // ═══════════════════════════════════════════════════════════
  // 历史背景：
  //   - 早期代码使用 '火水未济'（上离下坎的传统命名）
  //   - nayiaEngine.js 为兼容旧数据，将 '火水未济' → '水火未济'（透明转换）
  //   - EIGHT_PALACES / SHI_YING_MAP / CHANGE_MAP 等预计算表已统一为 '水火未济'
  //   - YAO_TEXTS 原始填充时沿用了旧键名 '火水未济'，未同步
  // 修复：补充 '水火未济' 的 6 条别名，确保 deriveHexagram 返回的名称能直接查表。
  // 注意：请勿删除 '火水未济' 的键，旧数据/配置可能仍引用该名称。
  '水火未济|初': { original: '濡其尾，吝。', authorNote: '' },
  '水火未济|二': { original: '曳其轮，贞吉。', authorNote: '' },
  '水火未济|三': { original: '未济，征凶，利涉大川。', authorNote: '' },
  '水火未济|四': { original: '贞吉，悔亡，震用伐鬼方，三年有赏于大国。', authorNote: '' },
  '水火未济|五': { original: '贞吉，无悔，君子之光，有孚，吉。', authorNote: '' },
  '水火未济|上': { original: '有孚于饮酒，无咎，濡其首，有孚失是。', authorNote: '' }
};

// ═══════════════════════════════════════════
// 第七部分：世应定位表（京房八宫法）
// ═══════════════════════════════════════════
// 64卦 × 1条 = 64条记录

const SHI_YING_MAP = {
  // === 乾宫（金） ===
  '乾为天': { shi: 6, ying: 3 },  // 八纯
  '天风姤': { shi: 1, ying: 4 },  // 一世
  '天山遁': { shi: 2, ying: 5 },  // 二世
  '天地否': { shi: 3, ying: 6 },  // 三世
  '风地观': { shi: 4, ying: 1 },  // 四世
  '山地剥': { shi: 5, ying: 2 },  // 五世
  '火地晋': { shi: 4, ying: 1 },  // 游魂
  '火天大有': { shi: 3, ying: 6 },  // 归魂
  // === 震宫（木） ===
  '震为雷': { shi: 6, ying: 3 },  // 八纯
  '雷地豫': { shi: 1, ying: 4 },  // 一世
  '雷水解': { shi: 2, ying: 5 },  // 二世
  '雷风恒': { shi: 3, ying: 6 },  // 三世
  '地风升': { shi: 4, ying: 1 },  // 四世
  '水风井': { shi: 5, ying: 2 },  // 五世
  '泽风大过': { shi: 4, ying: 1 },  // 游魂
  '泽雷随': { shi: 3, ying: 6 },  // 归魂
  // === 坎宫（水） ===
  '坎为水': { shi: 6, ying: 3 },  // 八纯
  '水泽节': { shi: 1, ying: 4 },  // 一世
  '水雷屯': { shi: 2, ying: 5 },  // 二世
  '水火既济': { shi: 3, ying: 6 },  // 三世
  '泽火革': { shi: 4, ying: 1 },  // 四世
  '雷火丰': { shi: 5, ying: 2 },  // 五世
  '地火明夷': { shi: 4, ying: 1 },  // 游魂
  '地水师': { shi: 3, ying: 6 },  // 归魂
  // === 艮宫（土） ===
  '艮为山': { shi: 6, ying: 3 },  // 八纯
  '山火贲': { shi: 1, ying: 4 },  // 一世
  '山天大畜': { shi: 2, ying: 5 },  // 二世
  '山泽损': { shi: 3, ying: 6 },  // 三世
  '火泽睽': { shi: 4, ying: 1 },  // 四世
  '天泽履': { shi: 5, ying: 2 },  // 五世
  '风泽中孚': { shi: 4, ying: 1 },  // 游魂
  '风山渐': { shi: 3, ying: 6 },  // 归魂
  // === 坤宫（土） ===
  '坤为地': { shi: 6, ying: 3 },  // 八纯
  '地雷复': { shi: 1, ying: 4 },  // 一世
  '地泽临': { shi: 2, ying: 5 },  // 二世
  '地天泰': { shi: 3, ying: 6 },  // 三世
  '雷天大壮': { shi: 4, ying: 1 },  // 四世
  '泽天夬': { shi: 5, ying: 2 },  // 五世
  '水天需': { shi: 4, ying: 1 },  // 游魂
  '水地比': { shi: 3, ying: 6 },  // 归魂
  // === 巽宫（木） ===
  '巽为风': { shi: 6, ying: 3 },  // 八纯
  '风天小畜': { shi: 1, ying: 4 },  // 一世
  '风火家人': { shi: 2, ying: 5 },  // 二世
  '风雷益': { shi: 3, ying: 6 },  // 三世
  '天雷无妄': { shi: 4, ying: 1 },  // 四世
  '火雷噬嗑': { shi: 5, ying: 2 },  // 五世
  '山雷颐': { shi: 4, ying: 1 },  // 游魂
  '山风蛊': { shi: 3, ying: 6 },  // 归魂
  // === 离宫（火） ===
  '离为火': { shi: 6, ying: 3 },  // 八纯
  '火山旅': { shi: 1, ying: 4 },  // 一世
  '火风鼎': { shi: 2, ying: 5 },  // 二世
  '水火未济': { shi: 3, ying: 6 },  // 三世
  '山水蒙': { shi: 4, ying: 1 },  // 四世
  '风水涣': { shi: 5, ying: 2 },  // 五世
  '天水讼': { shi: 4, ying: 1 },  // 游魂
  '天火同人': { shi: 3, ying: 6 },  // 归魂
  // === 兑宫（金） ===
  '兑为泽': { shi: 6, ying: 3 },  // 八纯
  '泽水困': { shi: 1, ying: 4 },  // 一世
  '泽地萃': { shi: 2, ying: 5 },  // 二世
  '泽山咸': { shi: 3, ying: 6 },  // 三世
  '水山蹇': { shi: 4, ying: 1 },  // 四世
  '地山谦': { shi: 5, ying: 2 },  // 五世
  '雷山小过': { shi: 4, ying: 1 },  // 游魂
  '雷泽归妹': { shi: 3, ying: 6 },  // 归魂
};


// ═══════════════════════════════════════════
// 第八部分：变卦查表（单线位翻转）
// ═══════════════════════════════════════════
// 64卦 × 6线位 = 384条记录
// 数组索引 0~5 对应 初/二/三/四/五/上

const CHANGE_MAP = {
  // === 乾宫（金） ===
  '乾为天': ['天风姤', '天火同人', '天泽履', '风天小畜', '火天大有', '泽天夬'],
  '天风姤': ['乾为天', '天山遁', '天水讼', '巽为风', '火风鼎', '泽风大过'],
  '天山遁': ['天火同人', '天风姤', '天地否', '风山渐', '火山旅', '泽山咸'],
  '天地否': ['天雷无妄', '天水讼', '天山遁', '风地观', '火地晋', '泽地萃'],
  '风地观': ['风雷益', '风水涣', '风山渐', '天地否', '山地剥', '水地比'],
  '山地剥': ['山雷颐', '山水蒙', '艮为山', '火地晋', '风地观', '坤为地'],
  '火地晋': ['火雷噬嗑', '水火未济', '火山旅', '山地剥', '天地否', '雷地豫'],
  '火天大有': ['火风鼎', '离为火', '火泽睽', '山天大畜', '乾为天', '雷天大壮'],
  // === 震宫（木） ===
  '震为雷': ['雷地豫', '雷泽归妹', '雷火丰', '地雷复', '泽雷随', '火雷噬嗑'],
  '雷地豫': ['震为雷', '雷水解', '雷山小过', '坤为地', '泽地萃', '火地晋'],
  '雷水解': ['雷泽归妹', '雷地豫', '雷风恒', '地水师', '泽水困', '水火未济'],
  '雷风恒': ['雷天大壮', '雷山小过', '雷水解', '地风升', '泽风大过', '火风鼎'],
  '地风升': ['地天泰', '地山谦', '地水师', '雷风恒', '水风井', '山风蛊'],
  '水风井': ['水天需', '水山蹇', '坎为水', '泽风大过', '地风升', '巽为风'],
  '泽风大过': ['泽天夬', '泽山咸', '泽水困', '水风井', '雷风恒', '天风姤'],
  '泽雷随': ['泽地萃', '兑为泽', '泽火革', '水雷屯', '震为雷', '天雷无妄'],
  // === 坎宫（水） ===
  '坎为水': ['水泽节', '水地比', '水风井', '泽水困', '地水师', '风水涣'],
  '水泽节': ['坎为水', '水雷屯', '水天需', '兑为泽', '地泽临', '风泽中孚'],
  '水雷屯': ['水地比', '水泽节', '水火既济', '泽雷随', '地雷复', '风雷益'],
  '水火既济': ['水山蹇', '水天需', '水雷屯', '泽火革', '地火明夷', '风火家人'],
  '泽火革': ['泽山咸', '泽天夬', '泽雷随', '水火既济', '雷火丰', '天火同人'],
  '雷火丰': ['雷山小过', '雷天大壮', '震为雷', '地火明夷', '泽火革', '离为火'],
  '地火明夷': ['地山谦', '地天泰', '地雷复', '雷火丰', '水火既济', '山火贲'],
  '地水师': ['地泽临', '坤为地', '地风升', '雷水解', '坎为水', '山水蒙'],
  // === 艮宫（土） ===
  '艮为山': ['山火贲', '山风蛊', '山地剥', '火山旅', '风山渐', '地山谦'],
  '山火贲': ['艮为山', '山天大畜', '山雷颐', '离为火', '风火家人', '地火明夷'],
  '山天大畜': ['山风蛊', '山火贲', '山泽损', '火天大有', '风天小畜', '地天泰'],
  '山泽损': ['山水蒙', '山雷颐', '山天大畜', '火泽睽', '风泽中孚', '地泽临'],
  '火泽睽': ['水火未济', '火雷噬嗑', '火天大有', '山泽损', '天泽履', '雷泽归妹'],
  '天泽履': ['天水讼', '天雷无妄', '乾为天', '风泽中孚', '火泽睽', '兑为泽'],
  '风泽中孚': ['风水涣', '风雷益', '风天小畜', '天泽履', '山泽损', '水泽节'],
  '风山渐': ['风火家人', '巽为风', '风地观', '天山遁', '艮为山', '水山蹇'],
  // === 坤宫（土） ===
  '坤为地': ['地雷复', '地水师', '地山谦', '雷地豫', '水地比', '山地剥'],
  '地雷复': ['坤为地', '地泽临', '地火明夷', '震为雷', '水雷屯', '山雷颐'],
  '地泽临': ['地水师', '地雷复', '地天泰', '雷泽归妹', '水泽节', '山泽损'],
  '地天泰': ['地风升', '地火明夷', '地泽临', '雷天大壮', '水天需', '山天大畜'],
  '雷天大壮': ['雷风恒', '雷火丰', '雷泽归妹', '地天泰', '泽天夬', '火天大有'],
  '泽天夬': ['泽风大过', '泽火革', '兑为泽', '水天需', '雷天大壮', '乾为天'],
  '水天需': ['水风井', '水火既济', '水泽节', '泽天夬', '地天泰', '风天小畜'],
  '水地比': ['水雷屯', '坎为水', '水山蹇', '泽地萃', '坤为地', '风地观'],
  // === 巽宫（木） ===
  '巽为风': ['风天小畜', '风山渐', '风水涣', '天风姤', '山风蛊', '水风井'],
  '风天小畜': ['巽为风', '风火家人', '风泽中孚', '乾为天', '山天大畜', '水天需'],
  '风火家人': ['风山渐', '风天小畜', '风雷益', '天火同人', '山火贲', '水火既济'],
  '风雷益': ['风地观', '风泽中孚', '风火家人', '天雷无妄', '山雷颐', '水雷屯'],
  '天雷无妄': ['天地否', '天泽履', '天火同人', '风雷益', '火雷噬嗑', '泽雷随'],
  '火雷噬嗑': ['火地晋', '火泽睽', '离为火', '山雷颐', '天雷无妄', '震为雷'],
  '山雷颐': ['山地剥', '山泽损', '山火贲', '火雷噬嗑', '风雷益', '地雷复'],
  '山风蛊': ['山天大畜', '艮为山', '山水蒙', '火风鼎', '巽为风', '地风升'],
  // === 离宫（火） ===
  '离为火': ['火山旅', '火天大有', '火雷噬嗑', '山火贲', '天火同人', '雷火丰'],
  '火山旅': ['离为火', '火风鼎', '火地晋', '艮为山', '天山遁', '雷山小过'],
  '火风鼎': ['火天大有', '火山旅', '水火未济', '山风蛊', '天风姤', '雷风恒'],
  '水火未济': ['火泽睽', '火地晋', '火风鼎', '山水蒙', '天水讼', '雷水解'],
  '山水蒙': ['山泽损', '山地剥', '山风蛊', '水火未济', '风水涣', '地水师'],
  '风水涣': ['风泽中孚', '风地观', '巽为风', '天水讼', '山水蒙', '坎为水'],
  '天水讼': ['天泽履', '天地否', '天风姤', '风水涣', '水火未济', '泽水困'],
  '天火同人': ['天山遁', '乾为天', '天雷无妄', '风火家人', '离为火', '泽火革'],
  // === 兑宫（金） ===
  '兑为泽': ['泽水困', '泽雷随', '泽天夬', '水泽节', '雷泽归妹', '天泽履'],
  '泽水困': ['兑为泽', '泽地萃', '泽风大过', '坎为水', '雷水解', '天水讼'],
  '泽地萃': ['泽雷随', '泽水困', '泽山咸', '水地比', '雷地豫', '天地否'],
  '泽山咸': ['泽火革', '泽风大过', '泽地萃', '水山蹇', '雷山小过', '天山遁'],
  '水山蹇': ['水火既济', '水风井', '水地比', '泽山咸', '地山谦', '风山渐'],
  '地山谦': ['地火明夷', '地风升', '坤为地', '雷山小过', '水山蹇', '艮为山'],
  '雷山小过': ['雷火丰', '雷风恒', '雷地豫', '地山谦', '泽山咸', '火山旅'],
  '雷泽归妹': ['雷水解', '震为雷', '雷天大壮', '地泽临', '兑为泽', '火泽睽'],
};


// ═══════════════════════════════════════════
// 第九部分：查询函数
// ═══════════════════════════════════════════

/**
 * 查询指定卦的世爻（主位）与应爻（客位）线位
 * @param {string} hexagramName - 64卦标准名称（如 "乾为天"）
 * @returns {{shiPosition: number, yingPosition: number} | null}
 *   shiPosition: 世爻线位 1~6（1=初, 6=上）
 *   yingPosition: 应爻线位 1~6
 *   无效输入返回 null
 */
function getShiYing(hexagramName) {
  const entry = SHI_YING_MAP[hexagramName];
  if (!entry) return null;
  return {
    shiPosition: entry.shi,
    yingPosition: entry.ying
  };
}

/**
 * 查询指定卦在指定线位翻转后的变卦结果
 * @param {string} hexagramName - 64卦标准名称
 * @param {number} yaoIndex - 线位索引 0~5（0=初, 5=上）
 * @returns {string | null} - 变卦后的卦名，无效输入返回 null
 */
function getChangedHexagram(hexagramName, yaoIndex) {
  const hexEntry = CHANGE_MAP[hexagramName];
  if (!hexEntry) return null;
  if (!Number.isInteger(yaoIndex) || yaoIndex < 0 || yaoIndex > 5) return null;
  return hexEntry[yaoIndex];
}

// ═══════════════════════════════════════════
// 第十部分：64卦八宫序（京房法）
// ═══════════════════════════════════════════
// 用于 nayiaEngine.js 等下游模块构建预计算表
// 8宫 × 8卦 = 64条记录

const EIGHT_PALACES = [
  // 乾宫（金）
  { name: '乾为天', upper: '乾', lower: '乾', type: '八纯' },
  { name: '天风姤', upper: '乾', lower: '巽', type: '一世' },
  { name: '天山遁', upper: '乾', lower: '艮', type: '二世' },
  { name: '天地否', upper: '乾', lower: '坤', type: '三世' },
  { name: '风地观', upper: '巽', lower: '坤', type: '四世' },
  { name: '山地剥', upper: '艮', lower: '坤', type: '五世' },
  { name: '火地晋', upper: '离', lower: '坤', type: '游魂' },
  { name: '火天大有', upper: '离', lower: '乾', type: '归魂' },

  // 震宫（木）
  { name: '震为雷', upper: '震', lower: '震', type: '八纯' },
  { name: '雷地豫', upper: '震', lower: '坤', type: '一世' },
  { name: '雷水解', upper: '震', lower: '坎', type: '二世' },
  { name: '雷风恒', upper: '震', lower: '巽', type: '三世' },
  { name: '地风升', upper: '坤', lower: '巽', type: '四世' },
  { name: '水风井', upper: '坎', lower: '巽', type: '五世' },
  { name: '泽风大过', upper: '兑', lower: '巽', type: '游魂' },
  { name: '泽雷随', upper: '兑', lower: '震', type: '归魂' },

  // 坎宫（水）
  { name: '坎为水', upper: '坎', lower: '坎', type: '八纯' },
  { name: '水泽节', upper: '坎', lower: '兑', type: '一世' },
  { name: '水雷屯', upper: '坎', lower: '震', type: '二世' },
  { name: '水火既济', upper: '坎', lower: '离', type: '三世' },
  { name: '泽火革', upper: '兑', lower: '离', type: '四世' },
  { name: '雷火丰', upper: '震', lower: '离', type: '五世' },
  { name: '地火明夷', upper: '坤', lower: '离', type: '游魂' },
  { name: '地水师', upper: '坤', lower: '坎', type: '归魂' },

  // 艮宫（土）
  { name: '艮为山', upper: '艮', lower: '艮', type: '八纯' },
  { name: '山火贲', upper: '艮', lower: '离', type: '一世' },
  { name: '山天大畜', upper: '艮', lower: '乾', type: '二世' },
  { name: '山泽损', upper: '艮', lower: '兑', type: '三世' },
  { name: '火泽睽', upper: '离', lower: '兑', type: '四世' },
  { name: '天泽履', upper: '乾', lower: '兑', type: '五世' },
  { name: '风泽中孚', upper: '巽', lower: '兑', type: '游魂' },
  { name: '风山渐', upper: '巽', lower: '艮', type: '归魂' },

  // 坤宫（土）
  { name: '坤为地', upper: '坤', lower: '坤', type: '八纯' },
  { name: '地雷复', upper: '坤', lower: '震', type: '一世' },
  { name: '地泽临', upper: '坤', lower: '兑', type: '二世' },
  { name: '地天泰', upper: '坤', lower: '乾', type: '三世' },
  { name: '雷天大壮', upper: '震', lower: '乾', type: '四世' },
  { name: '泽天夬', upper: '兑', lower: '乾', type: '五世' },
  { name: '水天需', upper: '坎', lower: '乾', type: '游魂' },
  { name: '水地比', upper: '坎', lower: '坤', type: '归魂' },

  // 巽宫（木）
  { name: '巽为风', upper: '巽', lower: '巽', type: '八纯' },
  { name: '风天小畜', upper: '巽', lower: '乾', type: '一世' },
  { name: '风火家人', upper: '巽', lower: '离', type: '二世' },
  { name: '风雷益', upper: '巽', lower: '震', type: '三世' },
  { name: '天雷无妄', upper: '乾', lower: '震', type: '四世' },
  { name: '火雷噬嗑', upper: '离', lower: '震', type: '五世' },
  { name: '山雷颐', upper: '艮', lower: '震', type: '游魂' },
  { name: '山风蛊', upper: '艮', lower: '巽', type: '归魂' },

  // 离宫（火）
  { name: '离为火', upper: '离', lower: '离', type: '八纯' },
  { name: '火山旅', upper: '离', lower: '艮', type: '一世' },
  { name: '火风鼎', upper: '离', lower: '巽', type: '二世' },
  { name: '水火未济', upper: '离', lower: '坎', type: '三世' },
  { name: '山水蒙', upper: '艮', lower: '坎', type: '四世' },
  { name: '风水涣', upper: '巽', lower: '坎', type: '五世' },
  { name: '天水讼', upper: '乾', lower: '坎', type: '游魂' },
  { name: '天火同人', upper: '乾', lower: '离', type: '归魂' },

  // 兑宫（金）
  { name: '兑为泽', upper: '兑', lower: '兑', type: '八纯' },
  { name: '泽水困', upper: '兑', lower: '坎', type: '一世' },
  { name: '泽地萃', upper: '兑', lower: '坤', type: '二世' },
  { name: '泽山咸', upper: '兑', lower: '艮', type: '三世' },
  { name: '水山蹇', upper: '坎', lower: '艮', type: '四世' },
  { name: '地山谦', upper: '坤', lower: '艮', type: '五世' },
  { name: '雷山小过', upper: '震', lower: '艮', type: '游魂' },
  { name: '雷泽归妹', upper: '震', lower: '兑', type: '归魂' },
];

module.exports = {
  // v1.0 导出（向后兼容）
  EIGHT_TRIGRAMS,
  HEXAGRAM_TEXTS,
  buildNatureToTrigramMap,
  buildElementToTrigramMap,

  // v2.0 新增导出
  NAYIA_MAP,
  WUXING_MATRIX,
  WUXING_RELATION_MAP,
  LIUQIN_TYPES,
  WUXING_ELEMENTS,
  YAO_TEXTS,
  SHI_YING_MAP,
  CHANGE_MAP,
  getShiYing,
  getChangedHexagram,

  // v2.0+ 八宫序（供 nayiaEngine.js 预计算表构建）
  EIGHT_PALACES
};
