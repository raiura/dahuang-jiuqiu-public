const Logger = require('../utils/logger');
const axios = require('axios');
const { assertExternalAIAllowed } = require('../utils/testExternalAiGuard');

// 【Phase 0 重构】引用共享数据模块，消除重复定义
const { EIGHT_TRIGRAMS, HEXAGRAM_TEXTS } = require('../constants/trigram-core');
const { renderSixYaoPrompt } = require('../prompts/hexagram');

const SENTENCE_PATTERNS = {
  '乾': '短句直接，如玉如刀',
  '坤': '长句铺陈，如地如母',
  '坎': '长句铺垫，短句收束',
  '离': '短句跳跃，句间有光',
  '震': '短句突发，留有余震',
  '艮': '短句凝固，如山如石',
  '巽': '长句渗透，无孔不入',
  '兑': '短句缺口，笑里藏刀'
};

const PUNCTUATION_RULES = {
  '乾': '禁用感叹号，句号如落子',
  '坤': '省略号可用，句号轻',
  '坎': '句号极重，禁用感叹号',
  '离': '句号轻，可用破折号',
  '震': '感叹号可用（仅限突发），句号重',
  '艮': '句号极重，禁用省略号',
  '巽': '逗号多，句号轻，可用分号',
  '兑': '问号可用，句号轻，感叹号禁用'
};

const METAPHOR_RULES = {
  '乾': '禁止比喻，直指本质',
  '坤': '允许比喻，以自然物为喻体',
  '坎': '禁止比喻，以实写虚',
  '离': '允许比喻，以光/火为喻体',
  '震': '禁止比喻，动作即语言',
  '艮': '禁止比喻，如山不言',
  '巽': '允许比喻，以风/气为喻体',
  '兑': '允许比喻，以缺口/刃为喻体'
};

const SENSES_ORDER = {
  '乾': ['视觉', '触觉'],
  '坤': ['触觉', '嗅觉', '视觉'],
  '坎': ['听觉', '触觉', '视觉'],
  '离': ['视觉', '听觉'],
  '震': ['听觉', '触觉'],
  '艮': ['触觉', '视觉'],
  '巽': ['嗅觉', '听觉', '触觉'],
  '兑': ['听觉', '视觉']
};

const TIME_SENSE = {
  '乾': '即时反应，无延迟',
  '坤': '延迟2拍，如大地吸收',
  '坎': '延迟1拍，如水波扩散',
  '离': '即时反应，如火光一闪',
  '震': '提前半拍，如预感雷声',
  '艮': '延迟3拍，如山不动',
  '巽': '无延迟，如风已至',
  '兑': '延迟半拍，如笑先于言'
};

const NARRATIVE_RHYTHM = {
  1: '乾·天行健：节奏明快，步步推进',
  2: '坤·地势坤：节奏舒缓，层层铺展',
  3: '震·雷动：节奏突变速，静动交替',
  4: '艮·山止：节奏极缓，凝滞感',
  5: '中·调和：节奏均匀，不疾不徐',
  6: '坎·水陷：节奏下沉，渐入深处',
  7: '离·火丽：节奏跳跃，明暗交替',
  8: '兑·泽说：节奏轻快，缺口跳跃'
};

const OPPOSITE_HEXAGRAMS = {
  '坎为水': { name: '离为火', symptoms: ['话多', '感叹号', '主动触碰', '眼神过亮'] },
  '离为火': { name: '坎为水', symptoms: ['沉默', '句号极重', '眼神暗', '回避'] },
  '乾为天': { name: '坤为地', symptoms: ['柔软', '长句', '感叹号多'] },
  '坤为地': { name: '乾为天', symptoms: ['僵硬', '短句', '句号重'] },
  '震为雷': { name: '艮为山', symptoms: ['突然静止', '无话', '动无可动'] },
  '艮为山': { name: '震为雷', symptoms: ['突然躁动', '话多', '静无可静'] },
  '巽为风': { name: '兑为泽', symptoms: ['缺口闭合', '无笑', '声音低'] },
  '兑为泽': { name: '巽为风', symptoms: ['话密', '笑不停', '无法静止'] },
  // === 新卦错卦 ===
  '雷天大壮': { name: '风地观', symptoms: ['退缩', '被动', '不敢动'] },
  '雷火丰': { name: '风水涣', symptoms: ['散漫', '无中心', '注意力涣散'] },
  '雷山小过': { name: '风泽中孚', symptoms: ['过度坦诚', '无边界感', '话多'] },
  '雷风恒': { name: '风雷益', symptoms: ['过于激进', '贪得无厌', '施恩图报'] },
  '雷泽归妹': { name: '风山渐', symptoms: ['过度谨慎', '犹豫不决', '止步不前'] },
  '山雷颐': { name: '泽风大过', symptoms: ['过度承担', '栋梁折断', '崩溃边缘'] },
  '山风蛊': { name: '泽雷随', symptoms: ['随波逐流', '盲从', '丢失自我'] },
  '山泽损': { name: '雷山小过', symptoms: ['盈满则溢', '过度支出', '边界模糊'] },
  '风雷益': { name: '雷风恒', symptoms: ['停滞', '不变通', '固守旧习'] },
  '风山渐': { name: '雷泽归妹', symptoms: ['急进', '仓促', '未备而行'] },
  '风泽中孚': { name: '雷山小过', symptoms: ['戒心过度', '疑心重', '无法信任'] },
  '泽雷随': { name: '山风蛊', symptoms: ['拒绝跟随', '独断专行', '顽固不化'] },
  '泽山咸': { name: '山泽损', symptoms: ['情感枯竭', '不动情', '封闭'] },
  '泽风大过': { name: '山雷颐', symptoms: ['拒绝养人', '吝啬给予', '自生自灭'] },
  '天雷无妄': { name: '地风升', symptoms: ['装腔作势', '虚张声势', '浮夸'] },
  '天水讼': { name: '地火明夷', symptoms: ['隐忍不发', '内伤', '暗痛'] },
  '天山遁': { name: '地泽临', symptoms: ['被迫露面', '无法躲藏', '暴露'] },
  '天风姤': { name: '地雷复', symptoms: ['反复无常', '无法遇见新人', '旧人循环'] },
  '天火同人': { name: '地水师', symptoms: ['孤军奋战', '无人同行', '众叛亲离'] },
  '天泽履': { name: '地山谦', symptoms: ['狂妄自大', '不知谦让', '礼崩'] },
  '地雷复': { name: '天风姤', symptoms: ['无法回归', '漂泊无根', '失而复失'] },
  '地山谦': { name: '天泽履', symptoms: ['卑微过头', '自我贬低', '不敢行走'] },
  '地风升': { name: '天雷无妄', symptoms: ['不实之升', '虚假繁荣', '泡沫'] },
  '水天需': { name: '火地晋', symptoms: ['虚浮张扬', '随波逐流', '情绪波动'] },
  '地泽临': { name: '天山遁', symptoms: ['逃避', '不敢面对', '临阵脱逃'] },
  // === v1.2 补全（26条）===
  '雷水解': { name: '风火家人', symptoms: ['优柔寡断', '外热内冷', '缺乏定力'] },
  '水火未济': { name: '水火未济', symptoms: ['虚浮张扬', '畏缩不前', '情绪波动'] },
  '火水未济': { name: '水火未济', symptoms: ['虚浮张扬', '畏缩不前', '情绪波动'] },
  '地水师': { name: '天火同人', symptoms: ['过度刚强', '外热内冷', '不知退让'] },
  '水风井': { name: '火雷噬嗑', symptoms: ['虚浮张扬', '冲动行事', '情绪波动'] },
  '水山蹇': { name: '火泽睽', symptoms: ['虚浮张扬', '言不由衷', '情绪波动'] },
  '水泽节': { name: '火山旅', symptoms: ['虚浮张扬', '拒绝变化', '情绪波动'] },
  '火雷噬嗑': { name: '水风井', symptoms: ['过度谨慎', '随风摇摆', '情绪下沉'] },
  '地火明夷': { name: '天水讼', symptoms: ['过度刚强', '畏缩不前', '不知退让'] },
  '火天大有': { name: '水地比', symptoms: ['过度谨慎', '随波逐流', '情绪下沉'] },
  '天地否': { name: '地天泰', symptoms: ['过度柔顺', '锋芒过露', '缺乏主见'] },
  '地天泰': { name: '天地否', symptoms: ['过度刚强', '随波逐流', '不知退让'] },
  '雷地豫': { name: '风天小畜', symptoms: ['优柔寡断', '锋芒过露', '缺乏定力'] },
  '火山旅': { name: '水泽节', symptoms: ['过度谨慎', '言不由衷', '情绪下沉'] },
  '火风鼎': { name: '水雷屯', symptoms: ['过度谨慎', '冲动行事', '情绪下沉'] },
  '火泽睽': { name: '水山蹇', symptoms: ['过度谨慎', '拒绝变化', '情绪下沉'] },
  '山地剥': { name: '泽天夬', symptoms: ['过度迎合', '锋芒过露', '情绪外露'] },
  '山天大畜': { name: '泽地萃', symptoms: ['过度迎合', '随波逐流', '情绪外露'] },
  '山水蒙': { name: '泽火革', symptoms: ['过度迎合', '外热内冷', '情绪外露'] },
  '山火贲': { name: '泽水困', symptoms: ['过度迎合', '畏缩不前', '情绪外露'] },
  '风天小畜': { name: '雷地豫', symptoms: ['躁动不安', '随波逐流', '缺乏耐心'] },
  '风地观': { name: '雷天大壮', symptoms: ['躁动不安', '锋芒过露', '缺乏耐心'] },
  '风水涣': { name: '雷火丰', symptoms: ['躁动不安', '外热内冷', '缺乏耐心'] },
  '风火家人': { name: '雷水解', symptoms: ['躁动不安', '畏缩不前', '缺乏耐心'] },
  '泽天夬': { name: '山地剥', symptoms: ['固执己见', '随波逐流', '停滞不前'] },
  '泽地萃': { name: '山天大畜', symptoms: ['固执己见', '锋芒过露', '停滞不前'] },
  '泽水困': { name: '山火贲', symptoms: ['固执己见', '外热内冷', '停滞不前'] },
  '泽火革': { name: '山水蒙', symptoms: ['固执己见', '畏缩不前', '停滞不前'] }
};

const YAO_POSITION_MAP = {
  '初': { bodyCoordinate: '足/踵', channel: '步态', lifeStage: '童年·根基' },
  '二': { bodyCoordinate: '小腿/膝', channel: '腿部', lifeStage: '少年·立身' },
  '三': { bodyCoordinate: '腰/股', channel: '转身', lifeStage: '青年·行事' },
  '四': { bodyCoordinate: '胸/背', channel: '呼吸', lifeStage: '壮年·担当' },
  '五': { bodyCoordinate: '面/口', channel: '眼神', lifeStage: '巅峰·主宰' },
  '上': { bodyCoordinate: '首/顶', channel: '发丝', lifeStage: '晚年·归宿' }
};

// 八卦核心译文（面向角色创作，组合卦自动拼接）
const TRIGRAM_TRANSLATIONS = {
  '乾': { core: '刚健充实', shell: '阳满而溢，如天覆万物', kernel: '句句落实，不说空话，像玉像刀' },
  '坤': { core: '虚怀承载', shell: '如地纳万物，一切都可以落在她身上', kernel: '不拒绝、不评判，给予走缝隙' },
  '坎': { core: '阳陷阴中', shell: '两阴夹一阳，阳被壳封住', kernel: '"冷"不是态度，是热力学结构——热量只能走缝隙' },
  '离': { core: '明于外虚于内', shell: '光在外、核在中', kernel: '"热"是表演，真正的温度在更深处' },
  '震': { core: '动于根基', shell: '一阳在下，动于最深处', kernel: '行动不预告，突发如雷，但根基极稳' },
  '艮': { core: '止于巅', shell: '一阳在上，凝固于顶点', kernel: '静止不是懒，是"已经到达"——不需要再移动' },
  '巽': { core: '入于微隙', shell: '一阴在下，渗透入微', kernel: '接近不声张，如风吹入窗缝，等你发现时已经满室都是她' },
  '兑': { core: '缺于上', shell: '一阴在上，缺口朝天', kernel: '"笑"有缺口——不是完整的高兴，是高处缺了一块，笑声从缺口漏出' }
};

/*
 * 以下常量仅为 hexagramDeriver.js 特有，不共享：
 * - SENTENCE_PATTERNS / PUNCTUATION_RULES / METAPHOR_RULES / SENSES_ORDER / TIME_SENSE
 *   → 观法七相推导专用，其他模块不使用
 * - NARRATIVE_RHYTHM → 叙事节奏映射（按八卦先天数 1~8）
 * - OPPOSITE_HEXAGRAMS → 错卦表（角色系统专用）
 * - YAO_POSITION_MAP / TRIGRAM_TRANSLATIONS → 爻位身体映射 + 卦核译文
 */

// 【Phase 0 重构】HEXAGRAM_TEXTS 与 EIGHT_TRIGRAMS 已迁移至 trigram-core.js

class HexagramDeriver {

  static deriveTranslation(hexagramName) {
    const upper = this.extractUpperTrigram(hexagramName);
    const lower = this.extractLowerTrigram(hexagramName);
    const u = TRIGRAM_TRANSLATIONS[upper];
    const l = TRIGRAM_TRANSLATIONS[lower];
    if (!u || !l) return '';
    if (upper === lower) {
      return `${u.shell}。八纯卦，${upper}气极盛，角色的"${u.core}"特质被放大到纯粹——${u.kernel}。`;
    }
    return `上卦${upper}（${u.core}）为外壳，下卦${lower}（${l.core}）为内核。外壳${u.shell}，${u.kernel}；内核${l.shell}，${l.kernel}。`;
  }

  static deriveObservationProtocol(congenital) {
    if (!congenital?.hexagram?.name) {
      Logger.warn('[HexagramDeriver] 无本命卦数据，跳过观法推导');
      return null;
    }

    const { hexagram, sixYao } = congenital;
    const upperTrigram = this.extractUpperTrigram(hexagram.name);
    const lowerTrigram = this.extractLowerTrigram(hexagram.name);

    const protocol = {
      language: {
        sentencePattern: this.getSentencePattern(upperTrigram),
        punctuation: this.getPunctuation(upperTrigram),
        metaphor: this.getMetaphorRule(upperTrigram)
      },
      senses: this.getSensesOrder(upperTrigram),
      timeSense: this.getTimeSense(upperTrigram),
      heatLeak: this.getHeatLeak(sixYao),
      coldShell: this.getColdShell(sixYao),
      narrativeRhythm: this.getNarrativeRhythm(hexagram.primordialNumber),
      oppositeAlert: this.getOppositeAlert(hexagram.name)
    };

    Logger.info('[HexagramDeriver] 观法推导完成:', hexagram.name);
    return protocol;
  }

  // 【Phase 0 重构】使用 wuxingNature（自然属性）构建映射，而非 element（五行属性）
  // 因为 element 已改为五行（金/木/水/火/土），而卦名解析需要自然属性（天/地/雷/风/水/火/山/泽）
  static _getNatureToTrigramMap() {
    const map = {};
    for (const [trigram, info] of Object.entries(EIGHT_TRIGRAMS)) {
      map[info.wuxingNature] = trigram;
    }
    return map;
  }

  static extractUpperTrigram(hexagramName) {
    if (!hexagramName) return '坎';
    // 【兼容修复】特殊卦名映射（命名与常规解析规则不一致）
    // 水火未济：EIGHT_PALACES 中 upper=离，但首字"水"会被解析为坎
    const NAME_OVERRIDES = {
      '水火未济': '离', '火水未济': '离',
      '水火既济': '坎'
    };
    if (NAME_OVERRIDES[hexagramName]) return NAME_OVERRIDES[hexagramName];
    // 旧格式：坎为水 → 坎
    const oldMatch = hexagramName.match(/^(\S+)为/);
    if (oldMatch) return oldMatch[1];
    // 新格式：雷水解 → 雷（取第一个字）
    const firstChar = hexagramName.charAt(0);
    if (EIGHT_TRIGRAMS[firstChar]) return firstChar;
    // 第一个字可能是自然属性（天、地、雷、风、水、火、山、泽）
    const natureMap = this._getNatureToTrigramMap();
    if (natureMap[firstChar]) return natureMap[firstChar];
    return '坎';
  }

  static extractLowerTrigram(hexagramName) {
    if (!hexagramName) return '坎';
    // 【兼容修复】特殊卦名映射
    const NAME_OVERRIDES = {
      '水火未济': '坎', '火水未济': '坎',
      '水火既济': '离'
    };
    if (NAME_OVERRIDES[hexagramName]) return NAME_OVERRIDES[hexagramName];
    // 旧格式：坎为水 → 对于八纯卦，下卦 = 上卦（"水"是坎的自然属性，不是八卦名）
    const oldMatch = hexagramName.match(/为(\S+)$/);
    if (oldMatch) {
      const matched = oldMatch[1];
      // 如果匹配到的是八卦名，直接返回
      if (EIGHT_TRIGRAMS[matched]) return matched;
      // 否则是八纯卦的自然属性，下卦 = 上卦
      const upper = this.extractUpperTrigram(hexagramName);
      return upper;
    }
    // 新格式：雷水解 → 取第二个字
    const secondChar = hexagramName.charAt(1);
    if (EIGHT_TRIGRAMS[secondChar]) return secondChar;
    // 第二个字可能是自然属性（水、火、山、泽、风、雷）
    const natureMap = this._getNatureToTrigramMap();
    if (natureMap[secondChar]) return natureMap[secondChar];
    return '坎';
  }

  static getSentencePattern(trigram) {
    return SENTENCE_PATTERNS[trigram] || SENTENCE_PATTERNS['坎'];
  }

  static getPunctuation(trigram) {
    return PUNCTUATION_RULES[trigram] || PUNCTUATION_RULES['坎'];
  }

  static getMetaphorRule(trigram) {
    return METAPHOR_RULES[trigram] || METAPHOR_RULES['坎'];
  }

  static getSensesOrder(trigram) {
    return SENSES_ORDER[trigram] || SENSES_ORDER['坎'];
  }

  static getTimeSense(trigram) {
    return TIME_SENSE[trigram] || TIME_SENSE['坎'];
  }

  static getNarrativeRhythm(primordialNumber) {
    return NARRATIVE_RHYTHM[primordialNumber] || NARRATIVE_RHYTHM[5];
  }

  // 从爻位名称提取位置键（初、二、三、四、五、上）
  static _extractYaoPositionKey(position) {
    if (!position) return '';
    if (position.startsWith('初')) return '初';
    if (position.startsWith('上')) return '上';
    // 九二、六三 → 第二个字是位置键
    return position.charAt(1) || '';
  }

  static getHeatLeak(sixYao) {
    if (!sixYao || sixYao.length === 0) {
      return { point: '无处泄露', channel: '无', trigger: '无' };
    }

    // 阳爻包含"九"：初九、九二、九三、九四、九五、上九
    const yangYao = sixYao.find(yao => yao.position && yao.position.includes('九'));
    if (!yangYao) {
      return { point: '无处泄露', channel: '无', trigger: '无' };
    }

    const posKey = this._extractYaoPositionKey(yangYao.position);
    const posInfo = YAO_POSITION_MAP[posKey];

    if (!posInfo) {
      return { point: '未知', channel: '未知', trigger: '对方先暴露脆弱' };
    }

    return {
      point: posInfo.bodyCoordinate,
      channel: posInfo.channel,
      trigger: '对方先暴露脆弱'
    };
  }

  static getColdShell(sixYao) {
    if (!sixYao || sixYao.length === 0) {
      return { point: '无', channel: '无', trigger: '无' };
    }

    // 阴爻包含"六"：初六、六二、六三、六四、六五、上六
    const yinYao = sixYao.find(yao => yao.position && yao.position.includes('六'));
    if (!yinYao) {
      return { point: '无', channel: '无', trigger: '无' };
    }

    const posKey = this._extractYaoPositionKey(yinYao.position);
    const posInfo = YAO_POSITION_MAP[posKey];

    if (!posInfo) {
      return { point: '未知', channel: '未知', trigger: '被触碰边界时' };
    }

    return {
      point: posInfo.bodyCoordinate,
      channel: posInfo.channel,
      trigger: '被触碰边界时'
    };
  }

  static getOppositeAlert(hexagramName) {
    return OPPOSITE_HEXAGRAMS[hexagramName] || { name: '未知', symptoms: [] };
  }

  static deriveYaoDefaults(sixYao) {
    if (!sixYao || sixYao.length === 0) return sixYao;

    return sixYao.map(yao => {
      // ★ SURGE-20260920-A1 位键提取修正（雷定音 2026-09-20 · TD-20260920-PLAYTEST-SURGE 批A · QMZ-20260920-001）
      //   旧：posKey = position.charAt(0) —— 标准爻位名（初六/九二/六三/九四/六五/上九）首字=初/九/六，
      //       对 YAO_POSITION_MAP（键=初/二/三/四/五/上）只有 初X/上X 命中，中间四爻全 miss ⇒
      //       默认身体坐标/人生阶段不补，玩家 test_vector 路径落库即空（3516 档荒逆实锤）。
      //   新：初/上 取首字；其余取末字（九二→二·六三→三）；顺带兼容 AI 路径倒序爻名（九初→初·九上→上）。
      //   ★拓展锚：若日后调整爻位词表/增爻位语义，请同步 YAO_POSITION_MAP 与本提取规则+单测 hexagram-yao-defaults.test.js。
      const pos = yao.position || '';
      const posKey = (pos.startsWith('初') || pos.startsWith('上')) ? pos.charAt(0) : pos.charAt(pos.length - 1);
      const posInfo = YAO_POSITION_MAP[posKey];

      return {
        ...yao,
        bodyCoordinate: yao.bodyCoordinate || (posInfo ? posInfo.bodyCoordinate : ''),
        lifeStage: yao.lifeStage || (posInfo ? posInfo.lifeStage : '')
      };
    });
  }

  static getTrigramInfo(trigramName) {
    return EIGHT_TRIGRAMS[trigramName] || null;
  }

  static getAllHexagramNames() {
    return Object.keys(OPPOSITE_HEXAGRAMS);
  }

  static getHexagramOptions() {
    const TRIGRAMS = ['乾','坤','震','巽','坎','离','艮','兑'];
    return Object.keys(HEXAGRAM_TEXTS)
      .filter(name => {
        // 过滤噪音键：八卦名直接拼接的非标准格式（如"震乾","乾坎"）
        // 这些键无实际卦名意义，会污染 lookup 结果
        if (name.length === 2 && TRIGRAMS.includes(name[0]) && TRIGRAMS.includes(name[1])) {
          return false;
        }
        return true;
      })
      .map((name) => {
      const upper = this.extractUpperTrigram(name);
      const lower = this.extractLowerTrigram(name);
      const upperInfo = EIGHT_TRIGRAMS[upper] || {};
      const lowerInfo = EIGHT_TRIGRAMS[lower] || {};
      const textInfo = HEXAGRAM_TEXTS[name] || {};
      const opposite = OPPOSITE_HEXAGRAMS[name] || { name: '未知', symptoms: [] };

      return {
        name,
        symbol: `${upperInfo.symbol || ''}${lowerInfo.symbol || ''}`,
        upperTrigram: upper,
        lowerTrigram: lower,
        upperElement: upperInfo.element || '',
        lowerElement: lowerInfo.element || '',
        oppositeName: opposite.name,
        original: textInfo.original || '',
        translation: textInfo.translation || this.deriveTranslation(name),
        primordialNumber: textInfo.primordialNumber || upperInfo.number || 6,
        shaoYongPosition: textInfo.shaoYongPosition || upperInfo.direction || ''
      };
    });
  }

  static _deriveYaoPositions(hexagramName) {
    const STRUCT = {
      '乾': [1, 1, 1], '坤': [0, 0, 0],
      '震': [0, 0, 1], '艮': [1, 0, 0],
      '离': [1, 0, 1], '坎': [0, 1, 0],
      '兑': [0, 1, 1], '巽': [1, 1, 0]
    };
    const upper = this.extractUpperTrigram(hexagramName);
    const lower = this.extractLowerTrigram(hexagramName);
    const uy = STRUCT[upper] || [0, 0, 0];
    const ly = STRUCT[lower] || [0, 0, 0];
    const pattern = [ly[0], ly[1], ly[2], uy[0], uy[1], uy[2]];
    const names = ['初', '二', '三', '四', '五', '上'];
    return pattern.map((isYang, i) => {
      const p = names[i];
      const s = isYang ? '\u4e5d' : '\u516d';
      return (p === '初' || p === '上') ? p + s : s + p;
    });
  }

  /**
   * 从 AI 响应文本中提取 JSON 数组
   * 兼容：纯数组、带 markdown 代码块、数组被截断、对象被分散等情况
   */
  static _extractArrayFromText(text) {
    if (!text || typeof text !== 'string') return null;

    // 去掉 markdown 代码块标记
    let cleaned = text.replace(/```json\s*|```\s*/gi, '').trim();

    // 1. 直接解析
    try {
      const parsed = JSON.parse(cleaned);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && Array.isArray(parsed.yaos)) return parsed.yaos;
      return null;
    } catch (e) {
      // ignore
    }

    // 2. 提取 [] 包裹的内容
    const start = cleaned.indexOf('[');
    const end = cleaned.lastIndexOf(']');
    if (start !== -1 && end !== -1 && end > start) {
      try {
        const parsed = JSON.parse(cleaned.slice(start, end + 1));
        if (Array.isArray(parsed)) return parsed;
      } catch (e) {
        // ignore
      }
    }

    // 3. 逐个对象提取（兼容截断：只取能完整解析的对象）
    // 支持最多一层嵌套的大括号
    const objRegex = /\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}/g;
    const objects = [];
    let match;
    while ((match = objRegex.exec(cleaned)) !== null) {
      try {
        const obj = JSON.parse(match[0]);
        if (obj && typeof obj === 'object') objects.push(obj);
      } catch (e) {
        // 解析失败则跳过该对象
      }
    }
    if (objects.length > 0) return objects;

    return null;
  }

  static async deriveSixYaoWithAI(description, congenital, aiSettings) {
    assertExternalAIAllowed('hexagramDeriver.deriveSixYaoWithAI');
    const hexName = congenital?.hexagram?.name || '坎为水';
    const positions = this._deriveYaoPositions(hexName);
    const bodyCoords = ['足/踵', '小腿/膝', '腰/股', '胸/背', '面/口', '首/顶'];
    const lifeStages = ['童年·根基', '少年·立身', '青年·行事', '壮年·担当', '巅峰·主宰', '晚年·归宿'];

    const positionsDesc = positions.map((p, i) => `${p}（${bodyCoords[i]}·${lifeStages[i]}）`).join('、');
    const prompt = renderSixYaoPrompt(hexName, positionsDesc, description);

    Logger.info('[HexagramDeriver] AI 六爻推导请求:', hexName, 'model:', aiSettings.model, 'url:', aiSettings.apiUrl);

    // 智能 URL 补全（与前端 ai-config-editor 的 testConnection 逻辑一致）
    let apiUrl = (aiSettings.apiUrl || '').replace(/\/$/, '');
    if (!apiUrl.includes('/chat/completions')) {
      apiUrl += apiUrl.endsWith('/v1') ? '/chat/completions' : '/v1/chat/completions';
    }

    let response;
    try {
      response = await axios.post(apiUrl, {
        model: aiSettings.model,
        messages: [
          { role: 'system', content: '你是角色设计专家，只返回 JSON 数组。' },
          { role: 'user', content: prompt }
        ],
        temperature: aiSettings.temperature || 0.7,
        max_tokens: 4000,
        stream: false
      }, {
        headers: {
          Authorization: `Bearer ${aiSettings.apiKey}`,
          'Content-Type': 'application/json'
        },
        timeout: 60000,
        responseType: 'json'
      });
    } catch (apiErr) {
      const status = apiErr.response?.status;
      const errBody = apiErr.response?.data;
      const msg = apiErr.code === 'ERR_BAD_RESPONSE'
        ? `AI API 响应异常（流中断）：模型 "${aiSettings.model}" 可能不正确或 API 返回格式异常，请确认模型名称。当前请求 URL: ${apiUrl}`
        : status === 404
        ? `AI API 返回 404：模型 "${aiSettings.model}" 在 ${apiUrl} 不存在，请检查 AI 预设中的模型名称`
        : status === 401 || status === 403
        ? `AI API 鉴权失败 (${status})：请检查 AI 预设中的 API Key`
        : status === 429
        ? `AI API 限流 (429)：请稍后重试或降低请求频率`
        : apiErr.code === 'ECONNREFUSED' || apiErr.code === 'ENOTFOUND'
         ? `无法连接到 AI API：${apiUrl}，请检查 Base URL 是否正确`
        : `AI API 调用失败 (${status || apiErr.code || '网络错误'})：${apiErr.message}`;
      Logger.error('[HexagramDeriver] AI API 错误:', msg);
      throw new Error(msg);
    }

    let yaos = this._extractArrayFromText(response.data.choices[0].message.content);

    // 第一次解析失败或爻数不足 6 个时（可能是 max_tokens 截断），用更严格的系统提示重试一次
    if (!yaos || yaos.length < 6) {
      Logger.warn(`[HexagramDeriver] 第一次六爻推导结果不完整（${yaos ? yaos.length : 0}/6），正在重试...`);
      try {
        const retryResponse = await axios.post(apiUrl, {
          model: aiSettings.model,
          messages: [
            { role: 'system', content: '你是角色设计专家。只返回合法 JSON 数组，不要任何解释文字，不要 markdown 代码块。' },
            { role: 'user', content: prompt }
          ],
          temperature: (aiSettings.temperature || 0.7) * 0.8,
          max_tokens: 6000,
          stream: false
        }, {
          headers: {
            Authorization: `Bearer ${aiSettings.apiKey}`,
            'Content-Type': 'application/json'
          },
          timeout: 60000,
          responseType: 'json'
        });
        yaos = this._extractArrayFromText(retryResponse.data.choices[0].message.content);
      } catch (retryErr) {
        Logger.warn('[HexagramDeriver] 重试失败:', retryErr.message);
      }
    }

    if (!yaos) {
      throw new Error('无法从 AI 响应中提取 JSON 数组');
    }

    const result = yaos.slice(0, 6).map((y, i) => ({
      position: y.position || positions[i],
      bodyCoordinate: y.bodyCoordinate || bodyCoords[i],
      lifeStage: y.lifeStage || lifeStages[i],
      physicalDetail: y.physicalDetail || '',
      spatialEvent: y.spatialEvent || '',
      systemXin: y.systemXin || '',
      systemXing: y.systemXing || ''
    }));

    while (result.length < 6) {
      const i = result.length;
      result.push({
        position: positions[i],
        bodyCoordinate: bodyCoords[i],
        lifeStage: lifeStages[i],
        physicalDetail: '',
        spatialEvent: '',
        systemXin: '',
        systemXing: ''
      });
    }

    Logger.info('[HexagramDeriver] AI 六爻推导完成:', result.length, '爻');
    return result;
  }

  // ═══════════════════════════════════════════
  // Phase B 新增：上下卦查卦名
  // ═══════════════════════════════════════════

  /**
   * 根据上卦和下卦查找卦象信息
   * @param {string} upperTrigram - 上卦名（如"离"）
   * @param {string} lowerTrigram - 下卦名（如"坎"）
   * @returns {object|null} - { name, symbol, primordialNumber, upperTrigram, lowerTrigram, shaoYongPosition }
   */
  static lookupHexagram(upperTrigram, lowerTrigram) {
    if (!upperTrigram || !lowerTrigram) return null;

    const options = this.getHexagramOptions();
    const found = options.find(o =>
      o.upperTrigram === upperTrigram && o.lowerTrigram === lowerTrigram
    );

    if (!found) return null;

    return {
      name: found.name,
      symbol: found.symbol,
      primordialNumber: found.primordialNumber,
      upperTrigram: found.upperTrigram,
      lowerTrigram: found.lowerTrigram,
      shaoYongPosition: found.shaoYongPosition
    };
  }

  /**
   * 【Phase EF 前置修复】按卦名查找卦象信息
   * @param {String} name - 卦名（如"火水未济"）
   * @returns {Object|null} - { name, symbol, primordialNumber, upperTrigram, lowerTrigram }
   */
  static lookupHexagramByName(name) {
    if (!name || typeof name !== 'string') return null;
    if (!this._hexagramNameCache) {
      this._hexagramNameCache = {};
      this.getHexagramOptions().forEach(o => {
        this._hexagramNameCache[o.name] = o;
      });
    }
    const found = this._hexagramNameCache[name];
    if (!found) return null;
    return {
      name: found.name,
      symbol: found.symbol,
      primordialNumber: found.primordialNumber,
      upperTrigram: found.upperTrigram,
      lowerTrigram: found.lowerTrigram,
      shaoYongPosition: found.shaoYongPosition
    };
  }

  /**
   * 根据观法测试向量推导先天结构（congenital）
   * @param {object} testVector - 八卦倾向向量，如 { 乾: 2.1, 坤: 0.8, ... }
   * @returns {object|null} - 完整的 congenital 结构（含 hexagram / hexagramText / sixYao / objectAnchors）
   */
  static deriveCongenitalFromVector(testVector) {
    if (!testVector || typeof testVector !== 'object') {
      Logger.warn('[HexagramDeriver] testVector 无效，跳过推导');
      return null;
    }

    // 1. 排序向量，取最高两项
    const entries = Object.entries(testVector)
      .filter(([_, val]) => typeof val === 'number')
      .sort((a, b) => b[1] - a[1]);

    if (entries.length === 0) {
      Logger.warn('[HexagramDeriver] testVector 无有效数值');
      return null;
    }

    const top = entries[0];
    const second = entries[1];

    // 2. 卦象判定：若最高项 >= 次高项 × 2，则八纯卦；否则组合卦
    let upperTrigram, lowerTrigram;
    if (!second || top[1] >= second[1] * 2) {
      upperTrigram = top[0];
      lowerTrigram = top[0];
    } else {
      upperTrigram = top[0];
      lowerTrigram = second[0];
    }

    // 3. 查表获取卦象信息
    const hexagramInfo = this.lookupHexagram(upperTrigram, lowerTrigram);
    if (!hexagramInfo) {
      Logger.warn(`[HexagramDeriver] 未找到卦象: ${upperTrigram}上${lowerTrigram}下`);
      return null;
    }

    // 4. 组装 hexagramText
    const textInfo = HEXAGRAM_TEXTS[hexagramInfo.name] || {};
    const hexagramText = {
      original: textInfo.original || '',
      translation: this.deriveTranslation(hexagramInfo.name),
      qiAnchor: '',
      xinAnchor: '',
      xingAnchor: ''
    };

    // 5. 生成六爻位称 + 补充默认值
    const positions = this._deriveYaoPositions(hexagramInfo.name);
    let sixYao = positions.map(pos => ({
      position: pos,
      bodyCoordinate: '',
      lifeStage: '',
      physicalDetail: '',
      spatialEvent: '',
      systemXin: '',
      systemXing: ''
    }));
    sixYao = this.deriveYaoDefaults(sixYao);

    Logger.info(`[HexagramDeriver] 向量推导完成: ${hexagramInfo.name} (${upperTrigram}上${lowerTrigram}下)`);

    return {
      hexagram: hexagramInfo,
      hexagramText,
      sixYao,
      objectAnchors: {
        nearBody: '',
        farObject: '',
        celestial: {
          star: { name: '', alias: '', hexagram: '', element: '' },
          bond: { acquiredAt: '出生时刻', manifestation: '', strength: 0.5 },
          resonance: {
            year: { boost: [], suppress: [], description: '' },
            month: { boost: [], suppress: [], description: '' },
            day: { boost: [], suppress: [], description: '' },
            hour: { boost: [], suppress: [], description: '' }
          },
          jupiter: { currentPosition: '', effect: '' }
        },
        geographic: ''
      }
    };
  }
}

module.exports = HexagramDeriver;