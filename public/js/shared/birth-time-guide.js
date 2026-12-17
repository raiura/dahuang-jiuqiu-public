/**
 * 出生时间提示/前置校验（玩家自定义角色 + 角色卡 NPC 共用）
 *
 * 权威时间来源：GET /api/games/:gameId/calendar → startTime（本书开场/起点时间）。
 * 规则：出生时间（八维 年→月→日→辰 等）晚于 startTime = 负龄 ⇒ 前端报错并请玩家重填。
 *       留空（无 birthTime/year）= 尚未排盘（合法）；不改变后端写入/命盘算法。
 *
 * 只做前端提示/前置拦截；后端 birthTimeGuard 的绝对年下限和后端负龄兜底仍是最后防线。
 */
(function(global) {
    'use strict';
    var HOUR_NAMES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
    var MIN_VALID_BIRTH_YEAR = 1000000;
    var TIME_FIELDS = ['origin', 'epoch', 'cycle', 'era', 'year', 'month', 'day', 'hour'];

    function _num(v, fallback) {
        var n = Number(v);
        return Number.isFinite(n) ? n : fallback;
    }
    function normalizeTime(t) {
        if (!t || t.year === undefined || t.year === null || t.year === '') return null;
        var year = _num(t.year, NaN);
        if (!Number.isFinite(year) || year <= 0) return null;
        return {
            origin: Math.max(1, _num(t.origin, 1) || 1),
            epoch: Math.max(1, _num(t.epoch, 1) || 1),
            cycle: Math.max(1, _num(t.cycle, 1) || 1),
            era: Math.max(1, _num(t.era, 1) || 1),
            year: year,
            month: _num(t.month, 1) || 1,
            day: _num(t.day, 1) || 1,
            hour: Math.max(0, _num(t.hour, 0) || 0)
        };
    }
    function compareTime(a, b) {
        for (var i = 0; i < TIME_FIELDS.length; i++) {
            var f = TIME_FIELDS[i];
            if (a[f] !== b[f]) return a[f] - b[f];
        }
        return 0;
    }
    function formatStartTime(startTime) {
        if (!startTime) return '';
        if (typeof startTime.display === 'string' && startTime.display.trim()) return startTime.display.trim();
        var st = normalizeTime(startTime);
        if (!st) return '';
        var hourName = HOUR_NAMES[((st.hour % 12) + 12) % 12];
        return st.year + '年' + st.month + '月' + st.day + '日' + hourName + '时';
    }
    function birthTimeHint(startTime) {
        var display = formatStartTime(startTime);
        if (!display) {
            return '未能读取本书开场时间；请稍后刷新重试。出生时间不得晚于本书开场时间，否则会负龄、无法生成框架珠。';
        }
        return '本书开场时间：' + display + '。出生时间不得晚于该时刻（晚于会负龄、无法生成框架珠）；填错会报错并请你重新填写。未填出生年＝尚未排盘，合法。';
    }
    /**
     * @returns {{ok:boolean, code?:string, message?:string}}
     *  - missing birthTime → ok（未排盘）
     *  - missing startTime → ok（未能读取书本历法，不误拦；hint 已提示）
     *  - birthTime > startTime → 负龄拒绝并提示重填
     */
    function validateBirthTime(birthTime, startTime) {
        if (!birthTime) return { ok: true };
        var rawYear = birthTime.year;
        if (rawYear === undefined || rawYear === null || rawYear === '') return { ok: true };
        if (!Number.isFinite(Number(rawYear)) || Number(rawYear) <= 0) {
            return { ok: false, code: 'invalid_birth_year', message: '出生年不是有效的大荒历绝对年，请填写百万级的绝对年（不是年龄），或留空表示尚未排盘。' };
        }
        if (Number(rawYear) < MIN_VALID_BIRTH_YEAR) {
            return { ok: false, code: 'invalid_birth_year', message: '出生年须是大荒历绝对年（百万级，不是「几岁」）；请重新填写，或留空表示尚未排盘。' };
        }
        var bt = normalizeTime(birthTime);
        var st = normalizeTime(startTime);
        if (!bt) return { ok: false, code: 'invalid_birth_time', message: '出生时间格式无效，请重新填写出生年、月、日和时辰。' };
        if (bt.month < 1 || bt.month > 12 || bt.day < 1 || bt.day > 30 || bt.hour < 0 || bt.hour > 11) {
            return { ok: false, code: 'invalid_birth_time', message: '出生时间格式无效：月份 1–12、日期 1–30、时辰 0–11；请重新填写。' };
        }
        if (!st) return { ok: true };
        if (compareTime(bt, st) > 0) {
            var display = formatStartTime(startTime);
            return { ok: false, code: 'negative_age', message: '出生时间不能晚于本书开场时间（' + display + '）；这样会算出负龄、无法生成框架珠。请重新填写更早的出生时间，或留空表示尚未排盘。' };
        }
        return { ok: true };
    }
    async function fetchBookCalendar(gameId) {
        if (!gameId) return null;
        var base = (typeof global.getAPIBase === 'function' && global.getAPIBase())
            || (global.location && global.location.origin ? global.location.origin + '/api' : '/api');
        base = String(base).replace(/\/$/, '');
        var headers = {};
        if (typeof global.getAuthHeaders === 'function') {
            try { headers = Object.assign({}, global.getAuthHeaders() || {}); } catch (_) { headers = {}; }
        }
        if (global.localStorage) {
            var token = global.localStorage.getItem('galgame_token') || global.localStorage.getItem('token') || '';
            if (token) headers.Authorization = 'Bearer ' + token;
        }
        var res = await fetch(base + '/games/' + encodeURIComponent(gameId) + '/calendar', { headers: headers });
        // 兼容测试桩 {status,json}（无 ok）；真实 fetch Response 的 ok=false 仍按 HTTP 错误。
        if (res && res.ok === false) throw new Error('HTTP ' + (res.status || '?'));
        var json = await res.json();
        if (json && json.success === false) throw new Error(json.message || '本书历法读取失败');
        return (json && json.data) || null;
    }

    var api = {
        MIN_VALID_BIRTH_YEAR: MIN_VALID_BIRTH_YEAR,
        normalizeTime: normalizeTime,
        compareTime: compareTime,
        formatStartTime: formatStartTime,
        birthTimeHint: birthTimeHint,
        validateBirthTime: validateBirthTime,
        fetchBookCalendar: fetchBookCalendar
    };
    global.DHBirthTimeGuide = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
