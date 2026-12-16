/**
 * TerritoryColors - 疆域染色共享模块（W-C1 势力配色第一片 · TD-TERRITORY-WC1-20260828）
 *
 * 象核：火天大有——疆域上色，天下大势一眼可见。
 * 接口即宪法（施工令设计核）：染法可换，接口不动。
 *
 * v1 染法：factionId 稳定散列 → 12 色确定性盘（同势力永远同色，跨页面/跨会话不漂）。
 * 消费方：public/js/map-window.js（主染面）、public/js/scene-editor/canvas-renderer.js（从染面）。
 * 观测台 v1 不染（离昭勘验 M-1：无地图载体），故 dialogue-bead-observatory.html 不引入本模块。
 *
 * 物种区分（M-6）：本模块按 factionId 散列取色，与观测台 js/observatory/detail.js 的
 * OWNER_COLORS（珠类型静态色表，六类）是两个物种，命名互不混用、互不复用。
 *
 * 用法：
 *   var c = TerritoryColors.getFactionColor(factionId);   // → { color: '#b71540', occupied: true }
 *   el.style.setProperty('--faction-border', c.color);
 */
(function(global) {
    'use strict';

    // ── 12 色确定性势力盘（TD-WC1 C1-5 设计建议值·雷定音可调；避让硬约束不变）──
    // 硬约束避让四带：金 #d4a574（层级 node-level1）/ 铜 #8a6d3b（node-level2）/
    // 选中红 #e94560（.map-node 选中+hover）/ 语义三色 #4ecdc4·#feca57·#ff6b6b（settings :root）。
    // 暗底 #1a1a2e / #0f0f1e 上高辨识。
    var FACTION_PALETTE = [
        '#b71540', // 深红
        '#e17055', // 陶橙
        '#c23616', // 赭
        '#26de81', // 草绿
        '#009432', // 深绿
        '#10ac84', // 松石
        '#2e86de', // 湖蓝
        '#5352ed', // 靛
        '#6c5ce7', // 紫
        '#a55eea', // 紫电
        '#e84393', // 品红
        '#fd79a8'  // 藕粉
    ];

    /**
     * 确定性字符串哈希（32位 FNV-1a 变体）
     *
     * 同构出处挂链（M-5，防「多处独立生成同一个值」反模式）：
     *   backend/services/celestialEngine.js:323-330 hashString —— 种子 0x811c9dc5、
     *   Math.imul(hash, 0x01000193)、返回 hash >>> 0，与本函数逐位一致。
     * 前端此前无任何既有 hash 惯例（public/js 零命中），故本模块自带并挂同构出处；
     * 前后端若未来需同色互认，算法必须保持逐位一致。
     * @pure 无随机、无时间因子 —— 「同势力跨刷新色不漂」的根。
     */
    function hashString(str) {
        var hash = 0x811c9dc5;
        for (var i = 0; i < str.length; i++) {
            hash ^= str.charCodeAt(i);
            hash = Math.imul(hash, 0x01000193);
        }
        return hash >>> 0; // 转为无符号32位
    }

    /**
     * getFactionColor - 势力 ID → 稳定色（接口宪法：签名永不变）
     *
     * 签名：getFactionColor(factionId, opts) → { color: '#xxxxxx'|null, occupied: boolean }
     * v1 行为：factionId 先 String 化归一（对齐 models/scene.js Mixed·String 化与
     *   props-renderer.js 现役 String() 比对先例）→ FNV-1a 散列 → hash % 12 盘色。
     *   染色路径零请求：不拉 /api/factions（C4-1）；势力名展示用缓存自带 factionName（C4-2）。
     *
     * 预留接口（未来接入不改签名）：
     *   opts.occupancy  → 占有率透明度/深浅分层（仍预留未实现）
     *   opts.transition → 易帜过渡态（TD-WC-3 2026-08-28 已启用：真值时返回对象追加
     *     transition:true 标记位，色值算法零变化——形状扩展存照；消费方
     *     props-renderer.js _playFactionTransition 以标记位为编辑器画布动效闸门）
     *   势力文档将来加 color 字段 → 本函数内优先读取（自定义势力色，仍预留未实现）
     *     ↑ HJVP2.1 X2 兑现（W-C-1.5·接口宪法兑现第二例·雷定音 (c) 案）：
     *     opts.color 优先读（取色源=Scene.factionOwnershipCache.factionColor——
     *     syncTerritoryCache 单写口物化·值取 Faction.color·调用侧零新请求），
     *     空串/非 #rrggbb 六位 hex=未自定义 → 散列兜底（v1 算法逐字节不动）。签名零变。
     */
    function getFactionColor(factionId, opts) {
        var id = String(factionId == null ? '' : factionId);
        // WC3 E3（接口宪法兑现第一例）：opts.transition 真值 → 追加 transition:true 标记位；
        // 色值算法零变化，无 opts 时返回形状与 v1 逐字段同形（既有染面消费者零影响）。
        var transitionMark = (opts && opts.transition) ? { transition: true } : {};
        if (!id) return Object.assign({ color: null, occupied: false }, transitionMark);
        // HJVP2.1 X2（兑现第二例）：自定义色优先——hex6 校验后直返；未自定义/脏值走散列兜底
        var custom = (opts && typeof opts.color === 'string') ? opts.color.trim() : '';
        if (/^#[0-9a-fA-F]{6}$/.test(custom)) {
            return Object.assign({ color: custom, occupied: true }, transitionMark);
        }
        return Object.assign({ color: FACTION_PALETTE[hashString(id) % FACTION_PALETTE.length], occupied: true }, transitionMark);
    }

    global.TerritoryColors = {
        getFactionColor: getFactionColor,
        hashString: hashString,
        PALETTE: FACTION_PALETTE
    };
})(window);
