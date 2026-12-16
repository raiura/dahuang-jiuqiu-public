/**
 * Trigram / Hexagram Core
 * 纯函数与常量：八卦基础、六十四卦名映射、六爻推导。
 * 无 DOM 依赖，可在任意上下文复用。
 */
(function(global) {
    'use strict';

    // V3 八卦基础表
    // element: 八卦自然属性（天/地/水/火/雷/山/风/泽），用于角色编辑器与应物显示
    // wuxing:   八卦对应五行（金/木/水/火/土），用于应物先天炁推导
    const TRIGRAM_BASE = [
        { name: '乾', symbol: '☰', element: '天', wuxing: '金', nature: '健', number: 1, position: '南方·夏·午', short: 'QianTian' },
        { name: '坤', symbol: '☷', element: '地', wuxing: '土', nature: '顺', number: 8, position: '北方·冬·子', short: 'KunDi' },
        { name: '坎', symbol: '☵', element: '水', wuxing: '水', nature: '陷', number: 6, position: '北方·冬·子夜', short: 'KanShui' },
        { name: '离', symbol: '☲', element: '火', wuxing: '火', nature: '丽', number: 3, position: '南方·夏·午', short: 'LiHuo' },
        { name: '震', symbol: '☳', element: '雷', wuxing: '木', nature: '动', number: 4, position: '东方·春·卯', short: 'ZhenLei' },
        { name: '艮', symbol: '☶', element: '山', wuxing: '土', nature: '止', number: 7, position: '东北·冬春', short: 'GenShan' },
        { name: '巽', symbol: '☴', element: '风', wuxing: '木', nature: '入', number: 5, position: '东南·春夏', short: 'XunFeng' },
        { name: '兑', symbol: '☱', element: '泽', wuxing: '金', nature: '悦', number: 2, position: '西方·秋·酉', short: 'DuiZe' }
    ];

    // 由上下卦组合推导本命卦名
    // 64卦名称 → [上卦, 下卦] 反向映射（兼容旧数据恢复）
    const HEXAGRAM_NAME_TO_TRIGRAMS = {
        '乾为天': ['乾','乾'], '坤为地': ['坤','坤'], '坎为水': ['坎','坎'],
        '离为火': ['离','离'], '震为雷': ['震','震'], '艮为山': ['艮','艮'],
        '巽为风': ['巽','巽'], '兑为泽': ['兑','兑'],
        '雷水解': ['坎','震'], '水火未济': ['坎','离'], '地水师': ['坎','坤'],
        '水天需': ['坎','乾'], '水风井': ['坎','巽'], '水山蹇': ['坎','艮'],
        '水泽节': ['坎','兑'], '火水未济': ['离','坎'], '火雷噬嗑': ['离','震'],
        '地火明夷': ['离','坤'], '火天大有': ['离','乾'], '火山旅': ['离','艮'],
        '火风鼎': ['离','巽'], '火泽睽': ['离','兑'], '天地否': ['乾','坤'],
        '地天泰': ['坤','乾'], '雷地豫': ['震','坤'], '雷天大壮': ['震','乾'],
        '雷火丰': ['震','离'], '雷山小过': ['震','艮'], '雷风恒': ['震','巽'],
        '雷泽归妹': ['震','兑'], '山地剥': ['艮','坤'], '山天大畜': ['艮','乾'],
        '山水蒙': ['艮','坎'], '山火贲': ['艮','离'], '山雷颐': ['艮','震'],
        '山风蛊': ['艮','巽'], '山泽损': ['艮','兑'], '风天小畜': ['巽','乾'],
        '风地观': ['巽','坤'], '风水涣': ['巽','坎'], '风火家人': ['巽','离'],
        '风雷益': ['巽','震'], '风山渐': ['巽','艮'], '风泽中孚': ['巽','兑'],
        '泽天夬': ['兑','乾'], '泽地萃': ['兑','坤'], '泽水困': ['兑','坎'],
        '泽火革': ['兑','离'], '泽雷随': ['兑','震'], '泽山咸': ['兑','艮'],
        '泽风大过': ['兑','巽'], '天雷无妄': ['乾','震'], '天水讼': ['乾','坎'],
        '天山遁': ['乾','艮'], '天风姤': ['乾','巽'], '天火同人': ['乾','离'],
        '天泽履': ['乾','兑'], '地雷复': ['坤','震'], '地山谦': ['坤','艮'],
        '地风升': ['坤','巽'], '地火明夷': ['离','坤'], '地泽临': ['坤','兑']
    };

    function deriveHexagramName(upper, lower) {
        const u = TRIGRAM_BASE.find(t => t.name === upper);
        const l = TRIGRAM_BASE.find(t => t.name === lower);
        if (!u || !l) return '未知卦';
        const nameMap = {
            '乾乾': '乾为天', '坤坤': '坤为地', '坎坎': '坎为水', '离离': '离为火',
            '震震': '震为雷', '艮艮': '艮为山', '巽巽': '巽为风', '兑兑': '兑为泽',
            // 坎为体
            '坎震': '雷水解', '坎离': '水火未济', '坎坤': '地水师', '坎乾': '水天需',
            '坎巽': '水风井', '坎艮': '水山蹇', '坎兑': '水泽节',
            // 离为体
            '离坎': '火水未济', '离震': '火雷噬嗑', '离坤': '地火明夷', '离乾': '火天大有',
            '离艮': '火山旅', '离巽': '火风鼎', '离兑': '火泽睽',
            // 乾坤
            '乾坤': '天地否', '坤乾': '地天泰',
            // 震为体
            '震坤': '雷地豫', '震坎': '雷水解', '震乾': '雷天大壮', '震离': '雷火丰',
            '震艮': '雷山小过', '震巽': '雷风恒', '震兑': '雷泽归妹',
            // 艮为体
            '艮坤': '山地剥', '艮乾': '山天大畜', '艮坎': '山水蒙', '艮离': '山火贲',
            '艮震': '山雷颐', '艮巽': '山风蛊', '艮兑': '山泽损',
            // 巽为体
            '巽乾': '风天小畜', '巽坤': '风地观', '巽坎': '风水涣', '巽离': '风火家人',
            '巽震': '风雷益', '巽艮': '风山渐', '巽兑': '风泽中孚',
            // 兑为体
            '兑乾': '泽天夬', '兑坤': '泽地萃', '兑坎': '泽水困', '兑离': '泽火革',
            '兑震': '泽雷随', '兑艮': '泽山咸', '兑巽': '泽风大过',
            // 乾为体（非纯卦）
            '乾震': '天雷无妄', '乾坎': '天水讼', '乾艮': '天山遁', '乾巽': '天风姤',
            '乾离': '天火同人', '乾兑': '天泽履', '乾坤': '天地否',
            // 坤为体（非纯卦）
            '坤震': '地雷复', '坤坎': '地水师', '坤艮': '地山谦', '坤巽': '地风升',
            '坤离': '地火明夷', '坤兑': '地泽临', '坤乾': '地天泰'
        };
        return nameMap[upper + lower] || nameMap[lower + upper] || (upper === lower ? u.name + '为' + u.element : u.name + l.name);
    }

    // 八卦三爻阴阳结构（从下往上：0=阴爻，1=阳爻）
    const TRIGRAM_YAO_STRUCTURE = {
        '乾': [1, 1, 1],  // ☰ 三阳
        '坤': [0, 0, 0],  // ☷ 三阴
        '震': [0, 0, 1],  // ☳ 一阳在下
        '艮': [1, 0, 0],  // ☶ 一阳在上
        '离': [1, 0, 1],  // ☲ 中虚
        '坎': [0, 1, 0],  // ☵ 阳陷阴中
        '兑': [0, 1, 1],  // ☱ 一阴在上
        '巽': [1, 1, 0]   // ☴ 一阴在下
    };

    // 根据上下卦生成六爻默认数组（下卦=初二三，上卦=四五六）
    function deriveDefaultSixYao(upperTrigram, lowerTrigram) {
        const upper = TRIGRAM_YAO_STRUCTURE[upperTrigram] || [0, 0, 0];
        const lower = TRIGRAM_YAO_STRUCTURE[lowerTrigram] || [0, 0, 0];
        // 六爻顺序：下卦初二三 + 上卦四五六
        const yaoPattern = [lower[0], lower[1], lower[2], upper[0], upper[1], upper[2]];
        const posNames = ['初', '二', '三', '四', '五', '上'];
        const bodyCoords = ['足/踵', '小腿/膝', '腰/股', '胸/背', '面/口', '首/顶'];
        const lifeStages = ['童年·根基', '少年·立身', '青年·行事', '壮年·担当', '巅峰·主宰', '晚年·归宿'];

        return yaoPattern.map((isYang, i) => {
            const prefix = posNames[i];
            const suffix = isYang ? '九' : '六';
            // 初爻和上爻特殊命名：初六/初九/上六/上九
            const position = (prefix === '初' || prefix === '上')
                ? prefix + suffix
                : suffix + prefix;
            return {
                position: position,
                bodyCoordinate: bodyCoords[i],
                lifeStage: lifeStages[i],
                physicalDetail: '',
                spatialEvent: '',
                systemXin: '',
                systemXing: ''
            };
        });
    }

    const TrigramCore = {
        TRIGRAM_BASE: TRIGRAM_BASE,
        HEXAGRAM_NAME_TO_TRIGRAMS: HEXAGRAM_NAME_TO_TRIGRAMS,
        TRIGRAM_YAO_STRUCTURE: TRIGRAM_YAO_STRUCTURE,
        deriveHexagramName: deriveHexagramName,
        deriveDefaultSixYao: deriveDefaultSixYao
    };

    // 暴露命名空间与独立全局（兼容旧代码）
    global.TrigramCore = TrigramCore;
    global.TRIGRAM_BASE = TRIGRAM_BASE;
    global.HEXAGRAM_NAME_TO_TRIGRAMS = HEXAGRAM_NAME_TO_TRIGRAMS;
    global.TRIGRAM_YAO_STRUCTURE = TRIGRAM_YAO_STRUCTURE;
    global.deriveHexagramName = deriveHexagramName;
    global.deriveDefaultSixYao = deriveDefaultSixYao;

})(typeof window !== 'undefined' ? window : this);
