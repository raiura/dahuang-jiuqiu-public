/**
 * Character Editor MingPan (Bazi) Module
 * 管理先天八字命盘引擎与 UI。
 */
(function(global) {
    'use strict';

    let currentMingPan = null;

    function getState() {
        return global.CharacterEditorState || {};
    }

    function syncToState() {
        const state = getState();
        if (state.currentMingPan !== undefined) {
            state.currentMingPan = currentMingPan;
        }
    }

    function init() {
        reset();
    }

    function reset() {
        currentMingPan = null;
        syncToState();
    }

    function loadFromCharacter(char) {
        if (!char) return;
        if (char.mingPan) {
            currentMingPan = JSON.parse(JSON.stringify(char.mingPan));
            if (currentMingPan.birthTime) {
                var bt = currentMingPan.birthTime;
                var originEl = document.getElementById('charBirthOrigin');
                if (originEl) originEl.value = bt.origin || 1;
                var epochEl = document.getElementById('charBirthEpoch');
                if (epochEl) epochEl.value = bt.epoch || 1;
                var cycleEl = document.getElementById('charBirthCycle');
                if (cycleEl) cycleEl.value = bt.cycle || 1;
                var eraEl = document.getElementById('charBirthEra');
                if (eraEl) eraEl.value = bt.era || 1;
                var yearEl = document.getElementById('charBirthYear');
                if (yearEl) yearEl.value = bt.year || 1;
                var monthEl = document.getElementById('charBirthMonth');
                if (monthEl) monthEl.value = bt.month || 1;
                var dayEl = document.getElementById('charBirthDay');
                if (dayEl) dayEl.value = bt.day || 1;
                var hourEl = document.getElementById('charBirthHour');
                if (hourEl) hourEl.value = bt.hour || 0;
            }
            renderMingPanResult();
        } else {
            currentMingPan = null;
            var originEl = document.getElementById('charBirthOrigin');
            if (originEl) originEl.value = 1;
            var epochEl = document.getElementById('charBirthEpoch');
            if (epochEl) epochEl.value = 1;
            var cycleEl = document.getElementById('charBirthCycle');
            if (cycleEl) cycleEl.value = 1;
            var eraEl = document.getElementById('charBirthEra');
            if (eraEl) eraEl.value = 1;
            var yearEl = document.getElementById('charBirthYear');
            if (yearEl) yearEl.value = 1;
            var monthEl = document.getElementById('charBirthMonth');
            if (monthEl) monthEl.value = 1;
            var dayEl = document.getElementById('charBirthDay');
            if (dayEl) dayEl.value = 1;
            var hourEl = document.getElementById('charBirthHour');
            if (hourEl) hourEl.value = 0;
            renderMingPanEmpty();
        }
        syncToState();
    }

    function render() {
        if (currentMingPan) {
            renderMingPanResult();
        } else {
            renderMingPanEmpty();
        }
    }

    function getData() {
        return {
            mingPan: currentMingPan
        };
    }

    // ═══════════════════════════════════════════
    // 先天八字命盘前端引擎（Agent-H v1.0）
    // ═══════════════════════════════════════════

    const BZ_TG = ['甲','乙','丙','丁','戊','己','庚','辛','壬','癸'];
    const BZ_DZ = ['子','丑','寅','卯','辰','巳','午','未','申','酉','戌','亥'];
    const BZ_TG_ELEM = {'甲':'木','乙':'木','丙':'火','丁':'火','戊':'土','己':'土','庚':'金','辛':'金','壬':'水','癸':'水'};
    const BZ_TG_YY = {'甲':'阳','乙':'阴','丙':'阳','丁':'阴','戊':'阳','己':'阴','庚':'阳','辛':'阴','壬':'阳','癸':'阴'};
    const BZ_NAYIN = {
      '甲子':'海中金','乙丑':'海中金','丙寅':'炉中火','丁卯':'炉中火','戊辰':'大林木','己巳':'大林木','庚午':'路旁土','辛未':'路旁土',
      '壬申':'剑锋金','癸酉':'剑锋金','甲戌':'山头火','乙亥':'山头火','丙子':'涧下水','丁丑':'涧下水','戊寅':'城头土','己卯':'城头土',
      '庚辰':'白蜡金','辛巳':'白蜡金','壬午':'杨柳木','癸未':'杨柳木','甲申':'泉中水','乙酉':'泉中水','丙戌':'屋上土','丁亥':'屋上土',
      '戊子':'霹雳火','己丑':'霹雳火','庚寅':'松柏木','辛卯':'松柏木','壬辰':'长流水','癸巳':'长流水','甲午':'沙中金','乙未':'沙中金',
      '丙申':'山下火','丁酉':'山下火','戊戌':'平地木','己亥':'平地木','庚子':'壁上土','辛丑':'壁上土','壬寅':'金箔金','癸卯':'金箔金',
      '甲辰':'覆灯火','乙巳':'覆灯火','丙午':'天河水','丁未':'天河水','戊申':'大驿土','己酉':'大驿土','庚戌':'钗钏金','辛亥':'钗钏金',
      '壬子':'桑柘木','癸丑':'桑柘木','甲寅':'大溪水','乙卯':'大溪水','丙辰':'沙中土','丁巳':'沙中土','戊午':'天上火','己未':'天上火',
      '庚申':'石榴木','辛酉':'石榴木','壬戌':'大海水','癸亥':'大海水'
    };
    const BZ_WUHU = {'甲':'丙','乙':'戊','丙':'庚','丁':'壬','戊':'甲','己':'丙','庚':'戊','辛':'庚','壬':'壬','癸':'甲'};
    const BZ_WUSHU = {'甲':'甲','乙':'丙','丙':'戊','丁':'庚','戊':'壬','己':'甲','庚':'丙','辛':'戊','壬':'庚','癸':'壬'};
    const BZ_MONTH_DZ = {1:2,2:3,3:4,4:5,5:6,6:7,7:8,8:9,9:10,10:11,11:0,12:1};
    const BZ_DZ_HEX = {'子':'坎','丑':'艮','寅':'艮','卯':'震','辰':'巽','巳':'巽','午':'离','未':'坤','申':'坤','酉':'兑','戌':'乾','亥':'坎'};

    function _bzYearPillar(year) {
        var o = ((year - 4) % 60 + 60) % 60;
        var g = BZ_TG[o % 10], z = BZ_DZ[o % 12];
        return {gan:g, zhi:z, element:BZ_TG_ELEM[g], nayin:BZ_NAYIN[g+z]||''};
    }
    // ★TD-WRITEGUARD P2-1（2026-09-11 小地道）前端止血：三处 `BZ_MONTH_DZ[m]` 一律用 `??` 取值。
    //   病灶：`BZ_MONTH_DZ[11] = 0`（十一月→子·表值本身**正确**）被 `||` 的 falsy 判据吞掉 ⇒ 回落 `2`（寅）
    //   ⇒ 前端把**子月**算成**寅月**（月柱支 / 命宫支 / 身宫支 三处同源），而后端 `MONTH_TO_DZ_INDEX[month]`
    //   是**直取**（`services/baziEngine.js:278/:368/:397`）⇒ 前端副本落库即污染（判例㉓：治取值 bug·不动表）。
    //   口径：`?? 2` 与后端同构——既保留「缺省月 ⇒ 寅」的既有兜底（后端 `normalizeBirthTime` 缺省 month→1→寅），
    //   又只剔除 `0` 被 falsy 吞掉这一条。★三处必须同改（`:` 同一 `mi` 语义·判例㉑）。
    //   锚：backend/tests/writeguard-mingpan-parity.test.js（全月差分·改前红在 month=11）。
    function _bzMonthPillar(yg, m) {
        var mi = BZ_MONTH_DZ[m] ?? 2;
        var mz = BZ_DZ[mi];
        var sg = BZ_WUHU[yg]||'丙';
        var mg = BZ_TG[(BZ_TG.indexOf(sg) + m - 1) % 10];
        return {gan:mg, zhi:mz, element:BZ_TG_ELEM[mg], nayin:BZ_NAYIN[mg+mz]||''};
    }
    function _bzDayPillar(y, m, d) {
        var td = (y * 360) + ((m - 1) * 30) + (d - 1);
        var o = td % 60;
        var g = BZ_TG[o % 10], z = BZ_DZ[o % 12];
        return {gan:g, zhi:z, element:BZ_TG_ELEM[g], nayin:BZ_NAYIN[g+z]||'', _method:'simplified'};
    }
    function _bzHourPillar(dg, hi) {
        var hz = BZ_DZ[hi % 12];
        var sg = BZ_WUSHU[dg]||'甲';
        var hg = BZ_TG[(BZ_TG.indexOf(sg) + hi) % 10];
        return {gan:hg, zhi:hz, element:BZ_TG_ELEM[hg], nayin:BZ_NAYIN[hg+hz]||''};
    }
    function _bzMingGong(m, hi, yg) {
        var mi = BZ_MONTH_DZ[m] ?? 2;   // ★P2-1：`??`（与后端 :368 直取同构·`0`=子月不得被 falsy 吞）
        var mgi = (mi - hi + 12) % 12;
        var mz = BZ_DZ[mgi];
        var ygi = BZ_TG.indexOf(BZ_WUHU[yg]||'丙');
        var mg = BZ_TG[(ygi + (mgi - 2 + 12) % 12) % 10];
        return {gan:mg, zhi:mz, hexagram:BZ_DZ_HEX[mz]||'坎', position:'命宫在'+mz+'宫', description:mg+mz+'命宫，天机初开'};
    }
    function _bzShenGong(m, hi, yg) {
        var mi = BZ_MONTH_DZ[m] ?? 2;   // ★P2-1：`??`（与后端 :397 直取同构·`0`=子月不得被 falsy 吞）
        var sgi = (mi + hi) % 12;
        var sz = BZ_DZ[sgi];
        var ygi = BZ_TG.indexOf(BZ_WUHU[yg]||'丙');
        var sg = BZ_TG[(ygi + (sgi - 2 + 12) % 12) % 10];
        return {gan:sg, zhi:sz, hexagram:BZ_DZ_HEX[sz]||'坎', position:'身宫在'+sz+'宫', description:sg+sz+'身宫，后天修为'};
    }
    function _bzDirection(yg, gender) {
        var yy = BZ_TG_YY[yg];
        if (!gender || gender === 'unknown') return '顺行';
        if ((yy === '阳' && gender === 'male') || (yy === '阴' && gender === 'female')) return '顺行';
        return '逆行';
    }
    function _bzDaXian(mz, mg, gender, yg, stepYears) {
        var dir = _bzDirection(yg, gender);
        var mi = BZ_DZ.indexOf(mz), mgi = BZ_TG.indexOf(mg);
        var res = [];
        for (var s = 1; s <= 12; s++) {
            var sa = (s - 1) * stepYears, ea = s * stepYears;
            var zi, gi;
            if (dir === '顺行') { zi = (mi + s - 1) % 12; gi = (mgi + s - 1) % 10; }
            else { zi = (mi - (s - 1) + 12) % 12; gi = (mgi - (s - 1) + 10) % 10; }
            var z = BZ_DZ[zi], g = BZ_TG[gi];
            res.push({step:s, startAge:sa, endAge:ea, gan:g, zhi:z, hexagram:BZ_DZ_HEX[z]||'坎', element:BZ_TG_ELEM[g]||'水', nayin:BZ_NAYIN[g+z]||'', description:'第'+s+'步大运·'+g+z+'·'+(BZ_NAYIN[g+z]||'')+'（'+sa+'-'+ea+'岁）'});
        }
        return res;
    }

    const REALM_STEP_YEARS_FRONTEND = {
        '练气': 100, '筑基': 100, '金丹': 200, '元婴': 500,
        '化神': 1000, '反虚': 5000, '真仙': 10000, '金仙': 10000
    };
    // ★TD-PLAYERGUARD P2-2（2026-09-11 小地道·雷定音 5「归一化同步前端副本」）：
    //   与后端 `services/baziEngine.js:getStepYearsByRealm` **逐字同规则** ——
    //     R0 falsy ⇒ 100；R1 `String(v).trim()` 后**只剥结尾一个「期」**；R2 查**精确键表**；R3 未命中 ⇒ 100。
    //   ★不剥「初期/中期/后期」·不做大小写/拼音/同义词/模糊匹配（与后端同一份"不做"清单）——
    //     不同源即出现「NPC 编辑器预览 100 / 落库 200」分叉（P0 B3-①-3）。
    //   ★本副本与后端之间的同源由 `backend/tests/writeguard-mingpan-parity.test.js` 的
    //     `REALMS`（已含 `练气期/金丹期/化神期` 别名组）差分守住 —— 前端副本不同源即**红**（判例㉑）。
    //   ★前端**不打针**（埋点属后端；前端只负责"预览与落库同值"）。
    function _getStepYearsByRealm(realm) {
        if (!realm) return 100;
        var raw = String(realm).trim();
        if (!raw) return 100;
        var key = raw.replace(/期$/, '');
        var hit = Object.prototype.hasOwnProperty.call(REALM_STEP_YEARS_FRONTEND, key)
            ? REALM_STEP_YEARS_FRONTEND[key] : undefined;
        return hit === undefined ? 100 : hit;
    }

    function _deriveMingPanFrontend(birthTime, gender, stepYears, realm) {
        var y = birthTime.year, m = birthTime.month, d = birthTime.day, h = birthTime.hour;
        // ★★TD-CALIBER C-2（HOURCHEN·2026-09-13 雷定音「birthtime.time，用辰」）：
        //   改前 = `Math.floor((h || 0) / 2) % 12`（本副本把 24h 小时折一次辰，与后端 `baziEngine.js:685` 同形）。
        //   定音后 `birthTime.hour` **就是辰位 0..11** ⇒ 折辰会让前端预览与后端落库**分叉**（同一 h
        //   前端 5 / 后端 10）⇒ 本副本与后端 `:685` **同批同改**（判例㉑ 对称归一化）。
        //   ★锚：backend/tests/writeguard-mingpan-parity.test.js（864 组差分；本行不同步即**必红**）
        //     + backend/tests/hourchen-c2.test.js。
        var hi = (h || 0) % 12;
        var yp = _bzYearPillar(y);
        var mp = _bzMonthPillar(yp.gan, m);
        var dp = _bzDayPillar(y, m, d);
        var hp = _bzHourPillar(dp.gan, hi);
        var mg = _bzMingGong(m, hi, yp.gan);
        var sg = _bzShenGong(m, hi, yp.gan);
        var dir = _bzDirection(yp.gan, gender);
        var sy = realm ? _getStepYearsByRealm(realm) : (stepYears || 100);
        var dx = _bzDaXian(mg.zhi, mg.gan, gender, yp.gan, sy);
        return {
            bazi:{year:yp, month:mp, day:dp, hour:hp},
            mingGong:mg, shenGong:sg,
            daXian:dx,
            qiYun:{direction:dir, startAge:0, solarTerm:'', daysToNextTerm:0},
            daXianConfig:{stepYears:sy}
        };
    }

    function deriveMingPan(birthTime, gender, realm) {
        var pan = _deriveMingPanFrontend(birthTime, gender, 100, realm);
        currentMingPan = {
            birthTime: birthTime,
            bazi: pan.bazi,
            mingGong: pan.mingGong,
            shenGong: pan.shenGong,
            daXian: pan.daXian,
            qiYun: pan.qiYun,
            daXianConfig: pan.daXianConfig
        };
        syncToState();
        renderMingPanResult();
        return currentMingPan;
    }

    function deriveMingPanFrontend() {
        var gender = document.getElementById('charGender')?.value || 'unknown';
        var o = Math.max(1, parseInt(document.getElementById('charBirthOrigin')?.value) || 1);
        var e = Math.max(1, parseInt(document.getElementById('charBirthEpoch')?.value) || 1);
        var c = Math.max(1, parseInt(document.getElementById('charBirthCycle')?.value) || 1);
        var r = Math.max(1, parseInt(document.getElementById('charBirthEra')?.value) || 1);
        var y = parseInt(document.getElementById('charBirthYear')?.value) || 1;
        var m = parseInt(document.getElementById('charBirthMonth')?.value) || 1;
        var d = parseInt(document.getElementById('charBirthDay')?.value) || 1;
        var h = parseInt(document.getElementById('charBirthHour')?.value) || 0;
        var realm = document.getElementById('charCultivationRealm')?.value || '';
        var birthTime = {origin:o, epoch:e, cycle:c, era:r, year:y, month:m, day:d, hour:h};
        return deriveMingPan(birthTime, gender, realm);
    }

    function clearMingPan() {
        currentMingPan = null;
        syncToState();
        var originEl = document.getElementById('charBirthOrigin');
        if (originEl) originEl.value = 1;
        var epochEl = document.getElementById('charBirthEpoch');
        if (epochEl) epochEl.value = 1;
        var cycleEl = document.getElementById('charBirthCycle');
        if (cycleEl) cycleEl.value = 1;
        var eraEl = document.getElementById('charBirthEra');
        if (eraEl) eraEl.value = 1;
        var yearEl = document.getElementById('charBirthYear');
        if (yearEl) yearEl.value = 1;
        var monthEl = document.getElementById('charBirthMonth');
        if (monthEl) monthEl.value = 1;
        var dayEl = document.getElementById('charBirthDay');
        if (dayEl) dayEl.value = 1;
        var hourEl = document.getElementById('charBirthHour');
        if (hourEl) hourEl.value = 0;
        renderMingPanEmpty();
    }

    function renderMingPanResult() {
        var pan = currentMingPan;
        if (!pan || !pan.bazi) { renderMingPanEmpty(); return; }
        var bz = pan.bazi;
        var yearEl = document.getElementById('mpYear');
        if (yearEl) yearEl.textContent = bz.year.gan + bz.year.zhi;
        var yearNayinEl = document.getElementById('mpYearNayin');
        if (yearNayinEl) yearNayinEl.textContent = bz.year.nayin;
        var monthEl = document.getElementById('mpMonth');
        if (monthEl) monthEl.textContent = bz.month.gan + bz.month.zhi;
        var monthNayinEl = document.getElementById('mpMonthNayin');
        if (monthNayinEl) monthNayinEl.textContent = bz.month.nayin;
        var dayEl = document.getElementById('mpDay');
        if (dayEl) dayEl.textContent = bz.day.gan + bz.day.zhi;
        var dayNayinEl = document.getElementById('mpDayNayin');
        if (dayNayinEl) dayNayinEl.textContent = bz.day.nayin;
        var hourEl = document.getElementById('mpHour');
        if (hourEl) hourEl.textContent = bz.hour.gan + bz.hour.zhi;
        var hourNayinEl = document.getElementById('mpHourNayin');
        if (hourNayinEl) hourNayinEl.textContent = bz.hour.nayin;
        var mingGongEl = document.getElementById('mpMingGong');
        if (mingGongEl) mingGongEl.textContent = pan.mingGong.position + ' (' + pan.mingGong.hexagram + ')';
        var shenGongEl = document.getElementById('mpShenGong');
        if (shenGongEl) shenGongEl.textContent = pan.shenGong.position + ' (' + pan.shenGong.hexagram + ')';
        var qiYunEl = document.getElementById('mpQiYun');
        if (qiYunEl) qiYunEl.textContent = pan.qiYun.direction + '（0岁起运）';
        var dayElementEl = document.getElementById('mpDayElement');
        if (dayElementEl) dayElementEl.textContent = bz.day.element;
        var sy = pan.daXianConfig?.stepYears || 100;
        var totalYears = sy * 12;
        var methodTagEl = document.getElementById('mingPanMethodTag');
        if (methodTagEl) {
            methodTagEl.textContent =
                (bz.day._method === 'simplified' ? '简化算法' : '精确算法') +
                ' · 步长' + sy + '年 · 十二步覆盖' + totalYears + '岁';
        }

        var dxHtml = '<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;font-size:11px;">';
        (pan.daXian || []).forEach(function(dx) {
            dxHtml += '<div style="background:rgba(0,0,0,0.1);border-radius:4px;padding:6px;">' +
                '<div style="color:var(--primary-light);font-weight:500;">'+dx.gan+dx.zhi+'</div>' +
                '<div style="color:var(--text-secondary);">'+dx.startAge+'-'+dx.endAge+'岁</div>' +
                '<div style="color:var(--text-secondary);font-size:10px;">'+dx.nayin+'</div>' +
                '</div>';
        });
        dxHtml += '</div>';
        var daXianListEl = document.getElementById('mpDaXianList');
        if (daXianListEl) daXianListEl.innerHTML = dxHtml;

        var resultEl = document.getElementById('mingPanResult');
        if (resultEl) resultEl.style.display = 'block';
        var emptyEl = document.getElementById('mingPanEmpty');
        if (emptyEl) emptyEl.style.display = 'none';
    }

    function renderMingPanEmpty() {
        var resultEl = document.getElementById('mingPanResult');
        if (resultEl) resultEl.style.display = 'none';
        var emptyEl = document.getElementById('mingPanEmpty');
        if (emptyEl) emptyEl.style.display = 'block';
    }

    const CharacterEditorMingpan = {
        init: init,
        reset: reset,
        loadFromCharacter: loadFromCharacter,
        render: render,
        deriveMingPan: deriveMingPan,
        getData: getData,
        _deriveMingPanFrontend: _deriveMingPanFrontend,
        deriveMingPanFrontend: deriveMingPanFrontend,
        clearMingPan: clearMingPan,
        renderMingPanResult: renderMingPanResult,
        renderMingPanEmpty: renderMingPanEmpty,
        get currentMingPan() { return currentMingPan; },
        set currentMingPan(v) { currentMingPan = v; syncToState(); }
    };

    global.CharacterEditorMingpan = CharacterEditorMingpan;
})(typeof window !== 'undefined' ? window : this);
