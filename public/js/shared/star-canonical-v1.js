/**
 * D1-1 命星 canonical v1 · Node / 浏览器共享唯一七字段来源。
 * 雷 2026-12-28 定音 C+；2026-12-30 授权默认出口切换。
 *
 * 只负责 star 七字段：不接 DB、不迁旧角色、不重算旧 resonance、不实现强水天玑。
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.DHStarCanonicalV1 = factory();
    }
})(typeof window !== 'undefined' ? window : globalThis, function () {
    'use strict';

    const DECISION_ID = 'DECIDE-20261228-XIANGSHU-D1-STAR-CANONICAL';
    const STAR_FIELDS = Object.freeze([
        'name', 'alias', 'hexagram', 'element', 'nature', 'position', 'brightness'
    ]);

    const CANONICAL_STAR_MAP = Object.freeze({
        '乾': Object.freeze({ name: '北斗第二星·天璇', alias: '巨门', hexagram: '乾', element: '金', nature: '健', position: '西北', brightness: '恒亮' }),
        '坤': Object.freeze({ name: '北斗第一星·天枢', alias: '贪狼', hexagram: '坤', element: '土', nature: '顺', position: '西南', brightness: '恒亮' }),
        '震': Object.freeze({ name: '北斗第四星·天权', alias: '文曲', hexagram: '震', element: '木', nature: '动', position: '东方', brightness: '隐现' }),
        '巽': Object.freeze({ name: '北斗第四星·天权', alias: '文曲', hexagram: '巽', element: '木', nature: '入', position: '东南', brightness: '隐现' }),
        '坎': Object.freeze({ name: '北斗第七星·摇光', alias: '破军', hexagram: '坎', element: '水', nature: '陷', position: '北方', brightness: '隐现' }),
        '离': Object.freeze({ name: '北斗第五星·玉衡', alias: '廉贞', hexagram: '离', element: '火', nature: '丽', position: '南方', brightness: '变星' }),
        '艮': Object.freeze({ name: '北斗第六星·开阳', alias: '武曲', hexagram: '艮', element: '土', nature: '止', position: '东北', brightness: '恒亮' }),
        '兑': Object.freeze({ name: '北斗第二星·天璇', alias: '巨门', hexagram: '兑', element: '金', nature: '悦', position: '西方', brightness: '恒亮' })
    });

    // 只登记隐藏星身份；没有强水判据、触发器或默认卦映射。
    const HIDDEN_TIANJI = Object.freeze({
        name: '北斗第三星·天玑',
        alias: '禄存',
        element: '水',
        brightness: '隐现'
    });

    /**
     * 保留旧 derive 的兼容算法：map 精确命中，否则取完整卦名首字；未知/缺省落坎。
     * 每次返回副本，调用方不得污染 canonical 常量。
     */
    function deriveDefaultStar(hexagramName) {
        const fullName = (hexagramName || '坎').trim();
        const hexagram = CANONICAL_STAR_MAP[fullName] ? fullName : fullName.charAt(0);
        const star = CANONICAL_STAR_MAP[hexagram] || CANONICAL_STAR_MAP['坎'];
        return { ...star };
    }

    return {
        DECISION_ID,
        CANONICAL_STAR_MAP,
        STAR_FIELDS,
        HIDDEN_TIANJI,
        deriveDefaultStar
    };
});
