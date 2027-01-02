function escapeHtml(text) {
    if (text === null || text === undefined) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

// ══════════════════════════════════════════════════════════════════════
// ★★TD-20261018-MOVESTATE #4（P3 实测）· 地图窗口「此地往事」渲染
//
// 病（逐字）：旧代码把「时间线条目 → HTML」整段写在 fetch 回调里；非移动分支
//   **只渲染 summary、从不读 flesh**。而凝缩态的过渡文本（`元册 21:136`）恰好以
//   「宿主场景珠 flesh 的末尾附言」落库，宿主珠又**不是** movement ⇒ 附言在游戏 UI
//   永不出现，`movementMeta.isCondensed` 的凝缩徽章也只在 movement 分支里（宿主珠走不到）。
//
// 修：① 非移动分支渲染 flesh 的**末行**（附言按约定就追加在末尾；map 是摘要视图，
//        整段倾倒会把「此地往事」撑成正文，故只取末行）；
//     ② 凝缩徽章改由 `movementMeta.isCondensed` 判定，不再要求 `beadType==='movement'`；
//     ③ 把渲染抽成**纯函数**（无 DOM / 无网络）——本仓前端无 jest，纯函数抽取是让
//        「附言必须出现在 HTML 里」可被红/绿验证的最小改动（见 movement-condensed-ui-consumption.test.js）。
//     ④ 附言文本优先取幂等标记 `metadata.condensedMoves[]`（一次位移一条 ⇒ 多次凝缩全可见）；
//        旧宿主珠没有标记时回落到 flesh 末行（向后兼容，不要求回填）。
// ══════════════════════════════════════════════════════════════════════
// ★TD-20261019-MOVEFLOW-NARRATIVE §十五 甲方案：`CHRONICLE_PHASE_NAMES`
//   （出发/途中/抵达/异变/改道）**已退役** —— 段标题改由下方区内的
//   `MOVEMENT_SEGMENT_PHASES`（启程/路途/抵达/变故/改道）出，与移动弹窗同一套词。
//   保留这段注释是为了让后来者知道"旧词表去哪了"，而不是以为它被误删。

/** 取 flesh 的**最后一行非空文本**（附言总是追加在末尾 ⇒ 末行即附言） */
function chronicleFleshTail(flesh) {
    if (typeof flesh !== 'string' || !flesh.trim()) return '';
    var lines = flesh.replace(/\r\n/g, '\n').split('\n');
    for (var i = lines.length - 1; i >= 0; i--) {
        if (lines[i].trim()) return lines[i].trim();
    }
    return '';
}

// ══════════════════════════════════════════════════════════════════════
// ★★TD-20261019-MOVEFLOW-NARRATIVE §十五「甲方案」B 面 · 「此地往事」里各息可展开
//
// 【做了什么】movement 珠的段列表不再逐段平铺，改由下方纯函数区
//   （buildMovementSegmentsHtml）产出：**按 phase 分组 + 每段标来源 + 默认折叠**。
//
// 【为什么】旧实现在这里直接 forEach 平铺 chronicle-entry-segment：既不分组、也不分辨
//   "这段是 AI 写的还是规则产的"；长行程（5~9 息）会把「此地往事」撑得很长。
//   而移动弹窗（movement-dialog.js）那一面**完全看不到这些段**，两边口径也不一致。
//
// 【为什么这么选（放弃了什么）】
//   ① buildChronicleEntryHtml 的判据/词表/附言逻辑一行不挪，只把"段列表"抽成新函数并在
//      movement 分支里调用 —— 它身上挂着 3 套既有锚（condensed-ui-consumption B6 /
//      position-trail-read C1d 等），动它就是拿既有回归面冒险。
//   ② 两份副本（本文件与 movement-dialog.js）**逐字相同**，由 jest 切片比对（见区头注释）：
//      放弃"抽公共文件"——那要动 map-window.html 的 script 列表与 ?v= 版本串，风险大于收益。
//   ③ ★词表统一为本文件区内的 启程/路途/抵达/变故/改道（旧词表是 出发/途中/抵达/异变/改道）：
//      与移动弹窗同一套词，雷才可能一眼对上两处。旧词表因此退役（避免两套词并存）。
// ══════════════════════════════════════════════════════════════════════
// ==MOVEMENT_SEGMENT_PURE_BEGIN==
// ★移动辰珠「各息叙事」渲染纯函数区（TD-20261019-MOVEFLOW-NARRATIVE §十五 甲方案）
//
// 【为什么有两份】本区在 movement-dialog.js（ES module）与 map-window.js（经典脚本）各有一份
//   **逐字相同**的副本：本仓前端无共享打包，新造共享文件会牵动 HTML 与 ?v= 版本串；
//   故用「同形副本 + 机器比对」代替「共享模块」——
//   backend/tests/movement-narrative-segment-render.test.js 会切出两边这段源码并断言逐字相等，
//   任一侧单独改动 ⇒ 必红（不是靠人记得同步）。
// 【切片约定】区内不得出现 ESM 导出关键字（本仓 ==*_PURE_BEGIN/END== 切片 eval 约定），
//   且只允许引用区外的 escapeHtml（两个文件各自有一份同义实现）。
// 【留口子】分组标题词表只此一处；改叫法 / 加 phase 只改 MOVEMENT_SEGMENT_PHASES（纪律 6）。
const MOVEMENT_SEGMENT_PHASES = [
    { phase: 'departure', label: '启程' },
    { phase: 'journey', label: '路途' },
    { phase: 'arrival', label: '抵达' },
    { phase: 'mutation', label: '变故' }
    // ★C-5 乙（雷 2026-10-23）：原 `{ phase: 'redirect', label: '改道' }` 已退役
];

// 不在词表里的 phase 落到这个组名下（宁可归到「其他」，也**不许丢段**）
const MOVEMENT_SEGMENT_FALLBACK_LABEL = '其他';

// ★展开后的列表**自己滚**（可调数值集中在这里·纪律 1/6）：
//   弹层 `.movement-dialog-modal` 是 `overflow:hidden`（滚动只给了 options），
//   若这里不给 max-height/overflow，9 息长文展开后会被直接裁掉且**滚不到**
//   ——那等于"能展开但看不全"，比不展开更误导。
//   地图窗口复用同一串：那一侧同样"长文别把此地往事撑成正文"。
//   ★嫌矮/嫌高就改这一个数（40vh），不必动结构。
const MOVEMENT_SEGMENT_BODY_STYLE = 'max-height:40vh;overflow-y:auto;';

/**
 * 段的正文字符串（非字符串/空 ⇒ ''，调用方据此跳过；不编占位、不渲染空行）
 * 被放弃的方案：给空段渲染「（此息无文）」——那会让"后端少写了一段"看起来像正常内容。
 */
function movementSegmentText(seg) {
    if (!seg || typeof seg.text !== 'string') return '';
    return seg.text.trim();
}

/**
 * 是否奇数息（1/3/5/7/9 = 安检点·元册 27）
 * 返回 null = breathIndex 缺失/非法（无法判断，绝不冒认）
 */
function isMovementSecurityBreath(breathIndex) {
    const n = Number(breathIndex);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.floor(n) % 2 === 1;
}

/**
 * 段的**来源**（只读后端记的 tagConfidence，不按位置猜）
 *
 * 0 < c < 1 ⇒ AI 叙事（生产写 0.8，见 playerMovementBeadService 的 aiUsed ? 0.8 : 1.0）
 * c >= 1    ⇒ 规则产出：奇数息 = 安检点；偶数息 = AI 未成/未接 ⇒ 模板兜底
 * 其余      ⇒ 来源未记（缺字段 / 0 / NaN）
 *
 * ★为什么不直接「奇数息标规则、偶数息标 AI」：AI 失败时偶数息落回模板，tagConfidence 仍是
 *   1.0 —— 按位置标 AI 就是**谎报来源**（雷要看的是"这 5 段里哪几段真是 AI 写的"）。
 */
function movementSegmentOrigin(seg) {
    const c = Number(seg && seg.tagConfidence);
    if (!Number.isFinite(c) || c <= 0) {
        return { key: 'unknown', label: '来源未记', cls: 'is-unknown', color: '#8a8a8a' };
    }
    if (c < 1) {
        return { key: 'ai', label: 'AI 叙事', cls: 'is-ai', color: '#d4a574' };
    }
    const security = isMovementSecurityBreath(seg && seg.breathIndex);
    if (security === true) return { key: 'rule', label: '规则·安检', cls: 'is-rule', color: '#8a8a8a' };
    if (security === false) return { key: 'rule', label: '规则·模板兜底', cls: 'is-rule', color: '#8a8a8a' };
    return { key: 'rule', label: '规则文案', cls: 'is-rule', color: '#8a8a8a' };
}

/**
 * 摘要计数（折叠标题用）：总数 + AI/规则/未记 各几段
 * ★数字全部**现场数**，不接受外部传入 —— 避免"标题说 5 段、里面只有 3 段"。
 */
function summarizeMovementSegments(segments) {
    const list = Array.isArray(segments) ? segments : [];
    let total = 0;
    let ai = 0;
    let rule = 0;
    let unknown = 0;
    list.forEach(function (seg) {
        if (!movementSegmentText(seg)) return;
        total += 1;
        const origin = movementSegmentOrigin(seg);
        if (origin.key === 'ai') ai += 1;
        else if (origin.key === 'rule') rule += 1;
        else unknown += 1;
    });
    return { total: total, ai: ai, rule: rule, unknown: unknown };
}

/** phase → 词表项（找不到 ⇒ null，由调用方归入「其他」） */
function movementSegmentPhaseDef(phase) {
    for (let i = 0; i < MOVEMENT_SEGMENT_PHASES.length; i++) {
        if (MOVEMENT_SEGMENT_PHASES[i].phase === phase) return MOVEMENT_SEGMENT_PHASES[i];
    }
    return null;
}

/**
 * segments → 分组（纯函数·不改入参·不抛）
 *
 * 组序 = 词表顺序（启程→路途→抵达→变故→改道），组内按时辰号升序；
 * 未知 phase 追加在末尾并标出原名（其他·xxx）。
 * @returns {Array<{phase:string,label:string,items:Array<{seg:Object,order:number,text:string}>}>}
 */
function groupMovementSegments(segments) {
    const list = Array.isArray(segments) ? segments : [];
    const buckets = new Map();
    const seenOrder = [];
    list.forEach(function (seg, index) {
        if (!seg || typeof seg !== 'object') return;
        const text = movementSegmentText(seg);
        if (!text) return;
        const rawPhase = typeof seg.phase === 'string' ? seg.phase.trim() : '';
        const phase = rawPhase || 'unknown';
        if (!buckets.has(phase)) {
            buckets.set(phase, []);
            seenOrder.push(phase);
        }
        buckets.get(phase).push({ seg: seg, order: index, text: text });
    });

    const groups = [];
    MOVEMENT_SEGMENT_PHASES.forEach(function (def) {
        if (!buckets.has(def.phase)) return;
        groups.push({ phase: def.phase, label: def.label, items: buckets.get(def.phase) });
    });
    seenOrder.forEach(function (phase) {
        if (movementSegmentPhaseDef(phase)) return;
        const label = phase === 'unknown'
            ? MOVEMENT_SEGMENT_FALLBACK_LABEL
            : MOVEMENT_SEGMENT_FALLBACK_LABEL + '·' + phase;
        groups.push({ phase: phase, label: label, items: buckets.get(phase) });
    });

    groups.forEach(function (group) {
        group.items.sort(function (a, b) {
            const an = Number(a.seg && a.seg.breathIndex);
            const bn = Number(b.seg && b.seg.breathIndex);
            if (Number.isFinite(an) && Number.isFinite(bn) && an !== bn) return an - bn;
            return a.order - b.order;
        });
    });
    return groups;
}

/** 单段 → HTML（第N息 + 来源标记 + 爻变/余气标签 + 正文） */
function buildMovementSegmentItemHtml(item) {
    const seg = (item && item.seg) || {};
    const text = (item && item.text) || '';
    const origin = movementSegmentOrigin(seg);
    const n = Number(seg.breathIndex);
    const hasIndex = Number.isFinite(n) && n > 0;
    const breath = hasIndex ? Math.floor(n) : '';
    let html = '<div class="chronicle-entry-segment movement-segment ' + origin.cls + '"' +
        ' data-breath="' + breath + '"' +
        ' data-phase="' + escapeHtml(typeof seg.phase === 'string' ? seg.phase : '') + '"' +
        ' data-origin="' + origin.key + '">';
    html += '<span class="chronicle-segment-phase movement-segment-head" style="color:#8a8a8a;margin-right:6px;white-space:nowrap;">' +
        (hasIndex ? '第' + breath + '息' : '第?息') + '</span>';
    html += '<span class="movement-segment-origin ' + origin.cls + '" style="color:' + origin.color + ';">［' + origin.label + '］</span>';
    if (seg.yaoTrigger && seg.yaoTrigger.triggered) {
        html += '<span class="chronicle-segment-yao movement-segment-yao">⚡爻变</span>';
    }
    if (seg.semanticTag) {
        html += '<span class="chronicle-segment-tag ' + escapeHtml(seg.semanticTag) + '">' + escapeHtml(seg.semanticTag) + '</span>';
    }
    html += '<div class="chronicle-segment-text movement-segment-text">' + escapeHtml(text) + '</div>';
    html += '</div>';
    return html;
}

/**
 * segments → **默认折叠**的整块 HTML；无可用段 ⇒ 返回 ''（调用方据此完全不渲染，不占位）
 *
 * ★折叠用原生 details/summary（不用 JS 开关）：不挂事件、不占状态、重复 render() 后行为一致；
 *   放弃"点按钮切 class"——弹层每次 render() 全量重建 DOM，事件与状态都要重挂/重存。
 * ★只折叠、**不截断**：文本整段留在 HTML 里（可逐字验），长文只是默认收起，不撑爆弹窗。
 *   放弃"截断 + 省略号"：那会把要展示的那句话本身切掉，与本节目的相反。
 */
function buildMovementSegmentsHtml(segments) {
    const groups = groupMovementSegments(segments);
    if (!groups.length) return '';
    const stat = summarizeMovementSegments(segments);
    const statBits = ['AI ' + stat.ai + ' 段', '规则 ' + stat.rule + ' 段'];
    if (stat.unknown) statBits.push('来源未记 ' + stat.unknown + ' 段');
    let html = '<details class="movement-segments chronicle-entry-segments" data-segment-count="' + stat.total + '">';
    html += '<summary class="movement-segments-summary" style="cursor:pointer;font-size:11px;opacity:.8;">' +
        '各息叙事 · 共 ' + stat.total + ' 段（' + statBits.join(' · ') + '）· 点此展开全部</summary>';
    html += '<div class="movement-segments-body" style="' + MOVEMENT_SEGMENT_BODY_STYLE + '">';
    groups.forEach(function (group) {
        html += '<div class="movement-segment-group" data-phase="' + escapeHtml(group.phase) + '">';
        html += '<div class="movement-segment-group-title" style="font-size:11px;font-weight:600;opacity:.75;margin:6px 0 4px;">' +
            escapeHtml(group.label) + '</div>';
        group.items.forEach(function (item) {
            html += buildMovementSegmentItemHtml(item);
        });
        html += '</div>';
    });
    html += '</div></details>';
    return html;
}
// ==MOVEMENT_SEGMENT_PURE_END==

/** 时间线条目 → HTML（唯一渲染入口；loadSceneChronicle 只负责取数与 innerHTML） */
function buildChronicleEntryHtml(e) {
    e = e || {};
    var st = e.spacetime || {};
    var timeStr = (st.year || '') + '年' + (st.month || '') + '月' + (st.day || '') + '日 ' + (st.hourName || '');
    var isMovement = e.beadType === 'movement';
    var mm = e.movementMeta || null;
    // ★宿主珠判据 = 「非 movement 且带凝缩象」，不是珠类型
    var isCondensedHost = !!(mm && mm.isCondensed && !isMovement);

    var html = '<div class="chronicle-entry' + (isMovement ? ' chronicle-entry-movement' : '') +
               (isCondensedHost ? ' chronicle-entry-condensed' : '') + '">';
    html += '<div class="chronicle-entry-time">' + timeStr + '</div>';

    if (isMovement && mm) {
        html += '<div class="chronicle-entry-movement-header">';
        html += '<span class="chronicle-entry-tag movement">辰珠·' + (mm.breathCount || 0) + '息</span>';
        if (mm.pathHexagram) {
            html += '<span class="chronicle-entry-tag path-hex">☯ ' + escapeHtml(mm.pathHexagram) + '</span>';
        }
        html += '</div>';

        var movementSummary = e.summary || (mm.startScene && mm.endScene ? mm.startScene + ' → ' + mm.endScene : '');
        if (movementSummary) {
            html += '<div class="chronicle-entry-summary">' + escapeHtml(movementSummary) + '</div>';
        }

        // TD-20260915-MOVEMENT-PHASE #5b：落库失败的凝缩存证珠——地图窗口显式可见（不静默）
        if (e.metadata && e.metadata.movementRecordFailed) {
            html += '<div class="chronicle-entry-meta" style="color:#e94560;">⚠ 该次移动记录失败（凝缩存证）</div>';
        }

        // ★甲方案 B 面：段列表收口到纯函数 `buildMovementSegmentsHtml`（按 phase 分组 +
        //   奇偶来源可辨 + 默认折叠）。旧实现在此处逐段平铺：文本、爻变/余气标签、class 词表
        //   都在新函数里逐个保留（既有锚 B6 仍绿）；差别只是"多了分组头与来源标记、默认收起"。
        //   ★接线钉 J5：这里必须真的调它（不是"函数写了没人调"）。
        var segmentsHtml = buildMovementSegmentsHtml(mm.segments);
        if (segmentsHtml) html += segmentsHtml;

        if (mm.isCondensed) {
            html += '<div class="chronicle-entry-meta">⚡ 凝缩态（瞬息抵达）</div>';
        } else if (mm.isIncomplete) {
            html += '<div class="chronicle-entry-meta">⏹ 截断弧（阳极封顶）</div>';
        }
    } else {
        html += '<div class="chronicle-entry-summary">' + escapeHtml(e.summary || '') + '</div>';
        html += (e.type === 'move' ? '<span class="chronicle-entry-tag move">移动</span>' : '') +
                (e.type === 'time' ? '<span class="chronicle-entry-tag time">时间</span>' : '');

        // ★#4：附言候选。优先用幂等标记（一次凝缩一条·可列全）；旧珠没有标记 ⇒ 回落末行。
        var appendTexts = [];
        if (mm && mm.isCondensed && e.metadata && Array.isArray(e.metadata.condensedMoves)) {
            appendTexts = e.metadata.condensedMoves
                .map(function(m) { return (m && m.transitionText) || ''; })
                .filter(function(t) { return !!t; });
        }
        if (!appendTexts.length) {
            var fleshTail = chronicleFleshTail(e.flesh);
            var summaryText = String(e.summary || '').trim();
            // 末行 == summary ⇒ 不是附言（避免同一句渲染两遍）
            if (fleshTail && fleshTail !== summaryText) appendTexts = [fleshTail];
        }
        appendTexts.forEach(function(t) {
            html += '<div class="chronicle-entry-flesh" style="white-space:pre-wrap;opacity:.85;">' +
                    escapeHtml(t) + '</div>';
        });

        // ★#4：凝缩徽章在宿主珠上可达（旧徽章只在 movement 分支 ⇒ 宿主珠永远走不到）
        if (mm && mm.isCondensed) {
            html += '<div class="chronicle-entry-meta chronicle-entry-condensed-badge">⚡ 凝缩态（瞬息抵达）</div>';
            if (mm.startScene || mm.endScene) {
                html += '<div class="chronicle-entry-meta">' +
                        escapeHtml(mm.startScene || '?') + ' → ' + escapeHtml(mm.endScene || '?') + '</div>';
            }
        }
    }

    html += '</div>';
    return html;
}

// ══════════════════════════════════════════════════════════════════════
// ★★P1 读侧② · 「此地往事」里的「最近从某处来到此地」
//
// ## 为什么必须另取数
// 凝缩态**不建珠**（`元册 21:135`）：过渡文本的权威载体是存档字段
// `usersaves.data.worldState.positionTrail`（设计稿 §四「不写珠，写地」）。
// 本窗口既有的 `chronicle/v2/timeline/scene` 只读**珠** ⇒ 珠里永远等不到凝缩位移
// （等一颗不存在的珠 = 又回到"附言丢失"那条老路）。
// ⇒ 用与观测台**同一个**只读 API（`/api/observatory/position-trail`）单独取一次。
//
// ## 与既有渲染的关系（不许破坏）
// `buildChronicleEntryHtml` 是珠条目的纯函数，**逐字不动**；本块是追加在列表最前面的
// 一条独立卡片（不同 class），取数失败/无轨迹时它整块不出现，原列表照旧。
//
// ## 归属必须显示（2026-10-19 真机"写错人"的教训）
// 只写"从某处来"而不写"是谁"，读侧无法对账这次位移落在谁头上；
// `player` 与 `character` 用不同前缀 + 原始 `type:id` 一并显示。
// ══════════════════════════════════════════════════════════════════════

/** 归属 → { label, cls }（与观测台同口径；两端不共享打包，故各自一份） */
function trailArrivalOwnerLabel(ownerType, ownerId) {
    var id = ownerId || '-';
    if (ownerType === 'player') return { label: '👤 玩家 · player:' + id, cls: 'trail-owner-player' };
    if (ownerType === 'character') return { label: '🧝 角色 · character:' + id, cls: 'trail-owner-character' };
    if (ownerType === 'scene') return { label: '🌍 场景 · scene:' + id, cls: 'trail-owner-scene' };
    if (ownerType === 'world') return { label: '🌐 世界 · world:' + id, cls: 'trail-owner-world' };
    // 缺 owner 的历史条目：诚实标"未记归属"，不猜成玩家
    return { label: '❓ 未记归属 · ' + (ownerType || '-') + ':' + id, cls: 'trail-owner-unknown' };
}

/** 游戏时刻 → 一行短文本；缺时刻显式写"时刻未记"（不静默留空） */
function trailArrivalTimeText(gt) {
    if (!gt || gt.year == null) return '时刻未记';
    var head = (gt.year != null ? gt.year + '年' : '') +
        (gt.month != null ? gt.month + '月' : '') +
        (gt.day != null ? gt.day + '日' : '');
    var tail = (gt.hour != null ? ' ' + gt.hour + '辰' : '');
    return (head + tail).trim() || '时刻未记';
}

/** sceneId → 可读名：优先本窗口已加载的场景表（零网络），否则取路径末段 */
function trailArrivalSceneName(sceneId) {
    var id = String(sceneId || '');
    if (!id) return '?';
    try {
        if (typeof MapWindow !== 'undefined' && MapWindow.state && Array.isArray(MapWindow.state.scenes)) {
            for (var i = 0; i < MapWindow.state.scenes.length; i++) {
                var s = MapWindow.state.scenes[i];
                if (s && s.sceneId === id) return s.sceneName || s.name || id.split('/').pop();
            }
        }
    } catch (_e) { /* 纯展示降级 */ }
    var parts = id.split('/');
    return parts[parts.length - 1] || id;
}

/**
 * 从 `positionTrail` 里挑「最近一次抵达 sceneId」的条目（纯函数）。
 * 判据 = `toScene === sceneId`，取 `at` 最大者；`at` 缺失/同毫秒时取数组里更靠后的一条
 * （存储顺序 = `$push` 追加顺序 = 时间顺序，靠后即更新）。
 */
function pickLatestTrailToScene(trail, sceneId) {
    if (!Array.isArray(trail) || !sceneId) return null;
    var pick = null;
    var pickT = -Infinity;
    trail.forEach(function (e) {
        if (!e || e.toScene !== sceneId) return;
        var t = new Date(e.at || 0).getTime();
        if (!isFinite(t)) t = 0;
        // `>=`：同毫秒时让后写的那条胜出（数组靠后 = 更新）
        if (!pick || t >= pickT) { pick = e; pickT = t; }
    });
    return pick;
}

/** 一条轨迹 → 「最近从 X 来到此地」卡片 HTML（纯函数；无轨迹时调用方不渲染本块） */
function buildTrailArrivalHtml(entry) {
    if (!entry) return '';
    var owner = trailArrivalOwnerLabel(entry.ownerType, entry.ownerId);
    var text = String(entry.text || '').trim();
    var from = trailArrivalSceneName(entry.fromScene);
    var to = trailArrivalSceneName(entry.toScene);
    var hexFrom = entry.pathHexagram || '?';
    var hexTo = entry.arrivalHexagram || '?';

    var html = '<div class="chronicle-entry chronicle-trail-arrival" ' +
        'data-owner-type="' + escapeHtml(entry.ownerType || '') + '" ' +
        'data-owner-id="' + escapeHtml(entry.ownerId || '') + '">';
    html += '<div class="chronicle-entry-time">⏱ ' + escapeHtml(trailArrivalTimeText(entry.gameTime)) + '</div>';
    html += '<div class="chronicle-entry-summary">' +
        '<span class="chronicle-entry-tag trail">🧭 最近从 ' + escapeHtml(from) + ' 来到此地</span></div>';
    html += '<div class="chronicle-entry-flesh" style="white-space:pre-wrap;opacity:.85;">' +
        escapeHtml(text || '（无过渡文本）') + '</div>';
    html += '<div class="chronicle-entry-meta trail-meta">' +
        '<span class="trail-hex">☯ ' + escapeHtml(hexFrom) + ' → ' + escapeHtml(hexTo) + '</span> ' +
        '<span class="' + owner.cls + '">' + escapeHtml(owner.label) + '</span>';
    if (entry.hostBeadEntryId) {
        html += ' <span class="trail-host">🔗 宿主 ' + escapeHtml(entry.hostBeadEntryId) + '</span>';
    } else {
        // ★任务 4：`hostBeadEntryId=null` = 轨迹记了但没附言；必须可见地说明，
        //   否则玩家/排查者会把空落点当成"这条轨迹没写完"。旧条目无 attachNote 也用同一句。
        var attachNote = entry.attachNote || '未附言·轨迹已记';
        html += ' <span class="trail-attach-note" data-attach-note="' + escapeHtml(attachNote) + '">' +
            escapeHtml(attachNote) + '</span>';
    }
    html += '</div>';
    // `to` 在标题里已由"此地"承担；仍写进 data 属性，便于人工核对"这条是不是这个场景的"
    html += '<span class="trail-to-scene" style="display:none;">' + escapeHtml(to) + '</span>';
    html += '</div>';
    return html;
}

var MapWindow = {
    // ★P5a：getPath/旧边权路径面板已标 legacy 并禁用；移动耗时权威是 D-4 resolveMoveCost。
    LEGACY_PATH_ENABLED: false,
    state: {
        scenes: [],
        currentView: 'world',
        currentRegionId: '',
        selectedNodeId: '',
        currentSceneId: '',
        worldTime: {},
        weather: '',
        weatherCode: '',
        celestialData: null,
        moveHighlight: null,
        // ★D-7C：D-7A world-map 只读投影（d1–d4 + worldAnchor）；world 视图平铺用
        worldMap: null,
        saveId: '',
        gameId: ''
    },

    init: function(saveId, gameId) {
        var self = this;
        self.state.saveId = saveId || '';
        self.state.gameId = gameId;

        // ★TD-20261231-UI-FINAL 批 2：顶栏「🌏 九丘总览」快捷回世界图按钮（addEventListener 绑定，无内联 onclick）
        var worldBtn = document.getElementById('mapWorldBtn');
        if (worldBtn) worldBtn.addEventListener('click', function() { self.switchView('world'); });

        // 检测 iframe 模式：隐藏原生关闭按钮和标题栏，由父页面控制
        if (window.self !== window.top) {
            var nativeCloseBtn = document.getElementById('mapCloseBtn');
            if (nativeCloseBtn) nativeCloseBtn.style.display = 'none';
            // 可选：调整布局，移除顶部标题栏以节省空间
            var header = document.querySelector('.map-header');
            if (header) header.style.display = 'none';
            document.body.classList.add('iframe-mode');
        }

        var token = (typeof getToken === 'function' ? getToken() : localStorage.getItem((window.APP_CONFIG?.KEYS?.TOKEN) || 'galgame_token')) || '';
        // ── HJVP2.3 Z1（A 类 #1 后端出值·离昭清单 Z1-5 两案取串行案）──
        // map-state 先行：worldTime.hour 在手后再拉场景列表并附 ?hour=，后端逐场景附 currentAtmosphere
        // 合成值（TimeEngine.getHourAtmosphere 唯一内核直出·前端零复刻连接词）。hour 缺省（预览模式无
        // saveId）时不带参——后端不出字段，getNodeAtmosphere 回落 override→default 两级兜底。
        var stateFetch = saveId
            ? fetch('/api/user/saves/' + saveId + '/map-state', {
                  headers: token ? { 'Authorization': 'Bearer ' + token } : {}
              }).then(function(r) { return r.json(); })
            : Promise.resolve({});

        stateFetch.then(function(stateData) {
            self.state.currentSceneId = (stateData.data && stateData.data.currentSceneId) || '';
            self.state.worldTime = (stateData.data && stateData.data.worldTime) || {};
            self.state.weather = (stateData.data && stateData.data.weather) || '';
            self.state.weatherCode = 'clear';

            // 若后端返回 celestial，优先从天象解析真实天气（worldState.weather 可能过时）
            if (stateData.data && stateData.data.celestial) {
                var resolved = WeatherRenderer.resolveWeatherFromCelestial(stateData.data.celestial);
                self.state.weather = resolved.name;
                self.state.weatherCode = resolved.code;
                self.state.celestialData = stateData.data.celestial;
            }

            // 时辰在手 → 场景列表带 ?hour= 让后端附 currentAtmosphere（Z1 A 类 #1 出值）
            var hour = (self.state.worldTime && self.state.worldTime.hour);
            // ★D-4 P0.1：附 domainTimeCost 供连线标注（与 /move 同源）
            var _qs = [];
            if (hour !== undefined && hour !== null) _qs.push('hour=' + encodeURIComponent(hour));
            _qs.push('withDomainCost=1');
            var scenesUrl = '/api/games/' + gameId + '/scenes?' + _qs.join('&');
            return fetch(scenesUrl).then(function(r) { return r.json(); });
        }).then(function(scenesData) {
            self.state.scenes = scenesData.data || [];

            // ★D-7C：world-map 只读投影（D-7A）；失败不阻断旧视图（静默降级，不伪造锚）
            fetch('/api/games/' + encodeURIComponent(gameId) + '/world-map')
                .then(function(r) { return r.json(); })
                .then(function(wm) {
                    if (!wm || wm.success === false || !wm.data) return;
                    self.state.worldMap = wm.data;
                    if (self.state.currentView === 'world') {
                        self.renderBackground();
                        self.renderCanvas();
                    }
                })
                .catch(function() { /* 降级：旧 world 视图 */ });

            // ★TD-20261230-MAP-CHARACTER-LAYER-3：角色层 init（懒取：进入 world 才取数）
            if (window.MapCharacterLayer) MapCharacterLayer.init({ canvas: document.getElementById('mapCanvas'), gameId: self.state.gameId, saveId: self.state.saveId });
            if (window.MapCharacterHints) MapCharacterHints.init({ canvas: document.getElementById('mapCanvas'), gameId: self.state.gameId, saveId: self.state.saveId });

            // 根据当前场景自动定位到最近的有意义的区域视图
            var currentSceneId = self.state.currentSceneId;
            if (currentSceneId) {
                // GW-013 C+：父级判定 parentRef 优先（移动后 sceneId 路径不再反映层级）
                var currentScene = self.state.scenes.find(function(s) { return s.sceneId === currentSceneId; });
                var regionId = currentScene
                    ? (SceneRenderer.getEffectiveParent(currentScene) || null)
                    : SceneRenderer.getParent(currentSceneId);
                // 如果父级只有一个子节点（只有当前场景自己），往上走一级以获取更丰富的上下文
                if (regionId && SceneRenderer.getChildren(self.state.scenes, regionId).length <= 1) {
                    var regionScene = self.state.scenes.find(function(s) { return s.sceneId === regionId; });
                    var grandparentId = regionScene
                        ? (SceneRenderer.getEffectiveParent(regionScene) || null)
                        : SceneRenderer.getParent(regionId);
                    if (grandparentId) regionId = grandparentId;
                }
                if (regionId) {
                    self.switchView('region', regionId);
                } else {
                    self.switchView('world');
                }
            } else {
                self.switchView('world');
            }
            // ★批 2：开图取 1 次角色数据（落在城图/区域也取；world 已由 show() 发出则内部 no-op；切层复用缓存）
            if (window.MapCharacterHints) MapCharacterHints.ensureLoaded('open');
            self.updateHeader();

            if (window.MapChannel) {
                window.MapChannel.init(self.state.saveId);

                window.MapChannel.subscribe('time-advanced', function(payload) {
                    self.state.worldTime = payload.newGameTime || self.state.worldTime;
                    self.updateHeader();
                    self.renderWeather();
                    self.renderCanvas();
                    if (window.MapCharacterLayer) MapCharacterLayer.refresh('time-advanced');
                    // ── HJVP2.3 Z1 活链案（TD 定音栏 2 默认·修正 M5）：时辰推进后重拉场景列表（带新 hour），
                    // 节点小字/详情侧栏随后端 currentAtmosphere 快照翻新；失败静默保留现值（快照降级窗口）。
                    var hour = (self.state.worldTime && self.state.worldTime.hour);
                    var _qs2 = [];
                    if (hour !== undefined && hour !== null) _qs2.push('hour=' + encodeURIComponent(hour));
                    _qs2.push('withDomainCost=1');
                    var scenesUrl = '/api/games/' + gameId + '/scenes?' + _qs2.join('&');
                    fetch(scenesUrl).then(function(r) { return r.json(); }).then(function(scenesData) {
                        if (!scenesData || !scenesData.data) return;
                        self.state.scenes = scenesData.data;
                        self.renderCanvas();
                        // 侧栏若开着（选中叶子场景）同步重绘氛围面（与 onNodeClick 同判定）
                        var selected = self.state.selectedNodeId;
                        var scene = selected ? self.state.scenes.find(function(s) { return s.sceneId === selected; }) : null;
                        if (scene && SceneRenderer.getChildren(self.state.scenes, scene.sceneId).length === 0) {
                            self.renderSidebar(scene);
                        }
                    }).catch(function() { /* 重拉失败保快照（降级窗口·不为噪音告警） */ });
                });

                window.MapChannel.subscribe('scene-moved', function(payload) {
                    var fromId = self.state.currentSceneId;
                    self.state.currentSceneId = payload.toSceneId || self.state.currentSceneId;
                    // ── HJVP2.3 Z4（到站活链·衍生①兑现）：写 mapHeader 到站氛围（✨ 前缀·空值隐藏）──
                    // 值源=主窗口 moveToScene 广播的 arrivalAtmosphere（与后端 move 响应 :901 同源·S45 针值可信度在案）
                    var atmEl = document.getElementById('mapHeaderAtmosphere');
                    if (atmEl) atmEl.textContent = payload.arrivalAtmosphere ? ('✨ ' + payload.arrivalAtmosphere) : '';
                    self.animateMovePath(fromId, payload.toSceneId);
                    self.updateHeader();
                    self.renderCanvas();
                    if (window.MapCharacterLayer) MapCharacterLayer.refresh('scene-moved');
                });

                window.MapChannel.subscribe('celestial-updated', function(payload) {
                    if (payload && payload.celestial) {
                        var resolved = WeatherRenderer.resolveWeatherFromCelestial(payload.celestial);
                        self.state.weather = resolved.name;
                        self.state.weatherCode = resolved.code;
                        self.state.celestialData = payload.celestial;
                        self.updateHeader();
                        self.renderWeather();
                    }
                });

                window.MapChannel.subscribe('save-switched', function() {
                    console.warn('[MapWindow] 主窗口切换了存档，请关闭并重新打开地图窗口');
                });

                self.updateHeader();
                self.renderWeather();
            }
        }).catch(function(err) {
            console.error('[MapWindow] init failed:', err);
        });
    },

    switchView: function(view, regionId) {
        regionId = regionId || '';
        this.state.currentView = view;
        this.state.currentRegionId = regionId;
        this.state.selectedNodeId = '';
        this.updateWorldButton();
        this.renderCanvas();
        this.renderBackground();
        this.renderBreadcrumb();
        this.clearSidebar();
    },

    renderBackground: function() {
        var canvas = document.getElementById('mapCanvas');
        if (!canvas) return;

        var self = this;
        var bgUrl = '';
        var bgSize = 'cover';

        if (self.state.currentView === 'world') {
            // ★D-7A/D-7C：world 视图用根「大荒世界」底图；D-7C 平铺时用 contain，
            //   与 FlatWorldMap.project 的图像矩形同口径（锚点 0..1 对齐）。
            var rootScene = self.state.scenes.find(function(s) {
                return s && (s.sceneId === 'dahuang' || !s.parentRef);
            });
            bgUrl = rootScene && rootScene.backgroundCG && rootScene.backgroundCG.levelView || '';
            if (self.state.worldMap) bgSize = 'contain';
        } else if (self.state.currentView === 'region' && self.state.currentRegionId) {
            var regionScene = self.state.scenes.find(function(s) {
                return s.sceneId === self.state.currentRegionId;
            });
            bgUrl = regionScene && regionScene.backgroundCG && regionScene.backgroundCG.levelView || '';
        }

        if (bgUrl) {
            canvas.style.backgroundImage = 'url("' + bgUrl + '")';
            canvas.style.backgroundSize = bgSize;
            canvas.style.backgroundPosition = 'center center';
            canvas.style.backgroundRepeat = 'no-repeat';
            canvas.style.backgroundColor = '#0f0f1e';
            
            // 新增：图片加载失败时降级到纯色背景
            var img = new Image();
            img.onerror = function() {
                canvas.style.backgroundImage = '';
                canvas.style.backgroundColor = '#0f0f1e';
                console.warn('[MapWindow] levelView 图片加载失败:', bgUrl);
            };
            img.src = bgUrl;
        } else {
            canvas.style.backgroundImage = '';
            canvas.style.backgroundSize = '';
            canvas.style.backgroundPosition = '';
            canvas.style.backgroundRepeat = '';
            canvas.style.backgroundColor = '';
        }
    },

    renderCanvas: function() {
        var canvas = document.getElementById('mapCanvas');
        if (!canvas) return;

        // ★P2-γ-1：离开城市卡片层时清理（切 world/region、卡片/节点图互切）
        if (window.CityView && typeof window.CityView.close === 'function') window.CityView.close();
        if (window.MapCharacterHints) MapCharacterHints.hide();
        var mapContainer = document.querySelector('.map-container');
        if (mapContainer) mapContainer.classList.remove('city-mode');

        var cw = canvas.clientWidth;
        var ch = canvas.clientHeight;
        var nodes = [];
        var self = this;

        // ★D-7C：world 视图改为平铺世界图（d3–d4=28；d1/d2 锚保留但隐藏）。
        //   数据 = D-7A world-map；无数据/失败才回落旧 world 视图（不伪造锚）。
        if (self.state.currentView === 'world' && window.FlatWorldMap && self.state.worldMap) {
            var flatCount = window.FlatWorldMap.render({
                canvas: canvas,
                nodes: self.state.worldMap.nodes,
                scenes: self.state.scenes,
                currentSceneId: self.state.currentSceneId,
                mapAspect: self.state.worldMap.mapAspect,
                onSelect: function(scene) { self.onNodeClick(scene); }
            });
            if (flatCount > 0) {
                // ★P1-2（D-7C 反核）：默认侧栏 313px 会遮住 6/28 点；平铺首次进入先收起，
                //   点节点再开（renderSidebar 会解除 hidden）。同时补 ☰ 按钮，关栏后能再开。
                var flatSidebar = document.getElementById('mapSidebar');
                if (flatSidebar && !self.state.selectedNodeId) flatSidebar.classList.add('hidden');
                var flatToggle = document.createElement('button');
                flatToggle.id = 'sidebarToggleBtn';
                flatToggle.className = 'sidebar-toggle-btn';
                flatToggle.title = '打开信息面板';
                flatToggle.textContent = '☰';
                flatToggle.onclick = function() { self.toggleSidebar(); };
                flatToggle.style.display = (flatSidebar && flatSidebar.classList.contains('hidden')) ? 'block' : 'none';
                canvas.appendChild(flatToggle);
                self.refreshCanvasStyles();
                if (window.MapCharacterLayer) MapCharacterLayer.show({ canvas: canvas, worldMap: self.state.worldMap, scenes: self.state.scenes });
                return;
            }
        }

        if (self.state.currentView === 'world') {
            nodes = SceneRenderer.getWorldViewNodes(self.state.scenes);
        } else {
            nodes = SceneRenderer.getRegionViewNodes(self.state.scenes, self.state.currentRegionId);
        }

        if (self.state.currentView === 'region' && self.state.currentRegionId) {
            var regionScene = self.state.scenes.find(function(s) {
                return s.sceneId === self.state.currentRegionId;
            });

            // ★P2-γ-1（2026-10-28 雷选 B）：d4 城/村/关 + d5 建筑 = CityView 城图卡栏；
            //   d1–3 仍节点图；isCutoff 卡片网格保留作 fallback/`?cityCards=0`。
            var cityCardsOn = true;
            try { cityCardsOn = new URLSearchParams(window.location.search).get('cityCards') !== '0'; } catch (_) { cityCardsOn = true; }
            if (cityCardsOn && window.CityView && regionScene && SceneRenderer.getDepth(regionScene) >= 4) {
                var cityChildren = SceneRenderer.getChildren(self.state.scenes, regionScene.sceneId);
                if (cityChildren.length) {
                    canvas.innerHTML = '';
                    var opened = window.CityView.open({
                        canvas: canvas,
                        parentScene: regionScene,
                        children: cityChildren,
                        currentSceneId: self.state.currentSceneId
                    });
                    if (opened) {
                        if (window.MapCharacterHints) MapCharacterHints.showCity({ canvas: canvas, scenes: self.state.scenes });
                        if (window.MapCharacterLayer) MapCharacterLayer.hide();
                        return;
                    }
                }
            }

            // 卡片视图：当前区域是终止层（isCutoff=true），用卡片网格替代地图连线
            if (regionScene && regionScene.isCutoff === true) {
                self.renderCardGrid(nodes);
                if (window.MapCharacterLayer) MapCharacterLayer.hide();
                return;
            }
        }

        if (window.MapCharacterLayer) MapCharacterLayer.hide();
        // ★TD-20261231-UI-FINAL 批 1：区域节点图同平铺世界图范式——未选中节点时先收起左侧栏（空白占位常驻压节点）；
        //   点节点 renderSidebar 会解除 hidden，下方 ☰ 按钮按 hidden 状态显隐可再展开。
        var regionSidebar = document.getElementById('mapSidebar');
        if (regionSidebar && !self.state.selectedNodeId) regionSidebar.classList.add('hidden');
        canvas.innerHTML = '';
        var toggleBtn = document.createElement('button');
        toggleBtn.id = 'sidebarToggleBtn';
        toggleBtn.className = 'sidebar-toggle-btn';
        toggleBtn.title = '打开信息面板';
        toggleBtn.textContent = '☰';
        toggleBtn.onclick = function() { self.toggleSidebar(); };
        toggleBtn.style.display = document.getElementById('mapSidebar').classList.contains('hidden') ? 'block' : 'none';
        canvas.appendChild(toggleBtn);

        var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('id', 'mapConnectionLayer');
        svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:1;overflow:visible;';
        canvas.appendChild(svg);

        nodes.forEach(function(scene) {
            var pos = SceneRenderer.scaleCoords(scene, cw, ch);
            var nodeEl = self.buildNode(scene, pos);
            canvas.appendChild(nodeEl);
        });

        self.renderConnections(nodes, cw, ch);
        self.renderLegend(nodes); // W-C1 C5-2：图例随画布重渲染（只重写 #mapLegend 自身 innerHTML，容器在 #mapCanvas 外不受重写影响）
        if (self.state.currentView === 'region' && window.MapCharacterHints) MapCharacterHints.showRegion({ canvas: canvas, regionId: self.state.currentRegionId || '', scenes: self.state.scenes });
    },

    // ══ W-C1 C5 疆域图例（#mapLegend · map-footer 常驻条）═══════════════════════
    // 聚合源=当前渲染 nodes 的 factionOwnershipCache 去重（Map by String(factionId)），零新请求（C4-3）；
    // 势力名用缓存自带 factionName（C4-2）；条目 data-faction-id 与节点 data-faction-id 同值（C5-3）；无归属不列。
    renderLegend: function(nodes) {
        var legend = document.getElementById('mapLegend');
        if (!legend) return;

        // C5-4 悬停高亮同色节点（决策②照做）：#mapLegend 上事件委托 mouseover/mouseout；
        // 容器只增不改（仅 innerHTML 重写），故一次性懒绑定。
        if (!legend.dataset.legendBound) {
            legend.dataset.legendBound = '1';
            var self = this;
            legend.addEventListener('mouseover', function(e) {
                var item = e.target.closest ? e.target.closest('.map-legend-item') : null;
                if (item && item.dataset.factionId) self.setLegendGlow(item.dataset.factionId, true);
            });
            legend.addEventListener('mouseout', function(e) {
                var item = e.target.closest ? e.target.closest('.map-legend-item') : null;
                if (item && item.dataset.factionId) self.setLegendGlow(item.dataset.factionId, false);
            });
        }

        var seen = {};
        var items = [];
        (nodes || []).forEach(function(scene) {
            var cache = scene.factionOwnershipCache;
            if (!cache || !cache.factionId) return;
            var key = String(cache.factionId);
            if (seen[key]) return;
            seen[key] = true;
            items.push({
                factionId: key,
                factionName: cache.factionName || key,
                // HJVP2.1 X2（(c) 案）：图例从已载场景 cache 去重聚合（factionName+factionColor 对·可见即列）——零新请求
                color: TerritoryColors.getFactionColor(key, { color: cache.factionColor || '' }).color
            });
        });
        if (!items.length) { legend.innerHTML = ''; return; } // 空图例=:empty 隐身（CSS .map-legend:empty）
        legend.innerHTML = items.map(function(item) {
            return '<span class="map-legend-item" data-faction-id="' + escapeHtml(item.factionId) + '">' +
                '<span class="map-legend-swatch" style="background:' + item.color + '"></span>' +
                escapeHtml(item.factionName) +
            '</span>';
        }).join('');
    },

    // C5-4 高亮执行：按 data-faction-id 加/摘 .legend-glow（box-shadow 通道，不与 hover/selected 的 border-color 红争源序）
    setLegendGlow: function(factionId, on) {
        var nodes = document.querySelectorAll('.map-node[data-faction-id="' + factionId + '"]');
        nodes.forEach(function(node) {
            if (on) { node.classList.add('legend-glow'); } else { node.classList.remove('legend-glow'); }
        });
    },

    renderConnections: function(nodes, cw, ch) {
        var svg = document.getElementById('mapConnectionLayer');
        if (!svg) return;
        svg.innerHTML = '';
        var self = this;
        nodes.forEach(function(scene) {
            if (!scene.adjacentScenes || !scene.adjacentScenes.length) return;
            scene.adjacentScenes.forEach(function(adj) {
                var target = nodes.find(function(s) { return s.sceneId === adj.sceneId; });
                if (!target) return;
                // ★P2-β-2（2026-10-28 雷选 A）：普通 sibling 边不再画；只画"例外通道"——
                //   dashed（门/特殊通路）或 waypoints（手绘路径）——以及查询中的 path/move 高亮。
                //   parentRef 层级由 world→region→card 钻取/面包屑表达，不再拉父子线。
                var isException = adj.lineType === 'dashed'
                    || (Array.isArray(adj.waypoints) && adj.waypoints.length > 0);
                var isHighlight = self.isPathEdge(scene.sceneId, adj.sceneId)
                    || self.isMoveEdge(scene.sceneId, adj.sceneId);
                if (!isException && !isHighlight) return;
                self.drawConnection(svg, scene, target, adj, cw, ch);
            });
        });
    },

    drawConnection: function(svg, source, target, adjData, cw, ch) {
        var sPos = SceneRenderer.scaleCoords(source, cw, ch);
        var tPos = SceneRenderer.scaleCoords(target, cw, ch);
        var sx = sPos.x;
        var sy = sPos.y;
        var tx = tPos.x;
        var ty = tPos.y;

        var points = sx + ',' + sy;
        if (adjData.waypoints && adjData.waypoints.length) {
            adjData.waypoints.forEach(function(wp) {
                var wx = (wp.x / 1000) * cw;
                var wy = (wp.y / 800) * ch;
                points += ' ' + wx + ',' + wy;
            });
        }
        points += ' ' + tx + ',' + ty;

        var lineType = adjData.lineType || 'solid';
        var lineClass = 'map-connection-line';
        if (lineType === 'dashed') lineClass += ' map-connection-dashed';
        if (lineType === 'glow') lineClass += ' map-connection-glow';
        if (lineType === 'hidden') lineClass += ' map-connection-hidden';

        var inPath = this.isPathEdge(source.sceneId, target.sceneId);
        var inMove = this.isMoveEdge(source.sceneId, target.sceneId);
        if (inPath || inMove) {
            lineClass += ' map-connection-path map-connection-flow';
        }

        var polyline = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
        polyline.setAttribute('points', points);
        polyline.setAttribute('class', lineClass);
        svg.appendChild(polyline);

        // 方向箭头（目标节点处）
        if (lineType !== 'hidden' || inPath || inMove) {
            var lastX = adjData.waypoints && adjData.waypoints.length ? (adjData.waypoints[adjData.waypoints.length-1].x / 1000) * cw : sx;
            var lastY = adjData.waypoints && adjData.waypoints.length ? (adjData.waypoints[adjData.waypoints.length-1].y / 800) * ch : sy;
            var angle = Math.atan2(ty - lastY, tx - lastX);
            var arrowLen = 8;
            var arrowAngle = Math.PI / 6;
            var ax1 = tx - arrowLen * Math.cos(angle - arrowAngle);
            var ay1 = ty - arrowLen * Math.sin(angle - arrowAngle);
            var ax2 = tx - arrowLen * Math.cos(angle + arrowAngle);
            var ay2 = ty - arrowLen * Math.sin(angle + arrowAngle);
            var arrow = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
            arrow.setAttribute('points', tx + ',' + ty + ' ' + ax1 + ',' + ay1 + ' ' + ax2 + ',' + ay2);
            arrow.setAttribute('class', 'map-connection-arrow');
            svg.appendChild(arrow);
        }

        // timeCost 标注（连线中点）
        if (lineType !== 'hidden') {
            // ★D-4 P0.1：优先域型耗时（后端 withDomainCost 注解）；0 显示「几步」
            var cost = (adjData.domainTimeCost !== undefined && adjData.domainTimeCost !== null)
                ? adjData.domainTimeCost
                : (adjData.timeCost || 1);
            var midX, midY;
            if (adjData.waypoints && adjData.waypoints.length) {
                var midIdx = Math.floor(adjData.waypoints.length / 2);
                midX = (adjData.waypoints[midIdx].x / 1000) * cw;
                midY = (adjData.waypoints[midIdx].y / 800) * ch;
            } else {
                midX = (sx + tx) / 2;
                midY = (sy + ty) / 2;
            }
            var costLabel = document.createElementNS('http://www.w3.org/2000/svg', 'text');
            costLabel.setAttribute('x', midX);
            costLabel.setAttribute('y', midY - 4);
            costLabel.setAttribute('text-anchor', 'middle');
            costLabel.setAttribute('class', 'map-connection-cost');
            costLabel.textContent = cost === 0 ? '几步' : (cost + '辰');
            svg.appendChild(costLabel);
        }
    },

    buildNode: function(scene, pos) {
        var self = this;
        var el = document.createElement('div');
        var level = SceneRenderer.getDepth(scene);
        // ★2026-10-27 视觉配置：只缩放图标（不再 transform 整个节点——
        //   整节点缩放不改布局/端口/连线锚点，且会连名字/端口一起放大；见 INV-20261028）
        var childCount = SceneRenderer.getChildren(self.state.scenes, scene.sceneId).length;
        var hasChildren = childCount > 0;
        var isCurrent = scene.sceneId === self.state.currentSceneId;
        var isSelected = scene.sceneId === self.state.selectedNodeId;
        var inReach = self.state.reachableSet && self.state.reachableSet[scene.sceneId] != null;
        var inPath = self.state.pathHighlight && self.state.pathHighlight.indexOf(scene.sceneId) >= 0;

        el.className = 'map-node ' + SceneRenderer.getNodeClass(scene.sceneId, isSelected, isCurrent, scene);
        if (inReach) el.classList.add('reachable');
        if (inPath) el.classList.add('path-highlight');
        el.style.left = pos.x + 'px';
        el.style.top = pos.y + 'px';
        el.dataset.sceneId = scene.sceneId;

        // ── W-C1 疆域染色挂点（主染面；接口宪法：染法可换接口不动）──
        // 类名契约（W-B-0 教训：发射名=类名）：JS 发射 'faction-owned' ⇄ CSS '.map-node.faction-owned'
        // （map-window.css，插于 .map-node 基块后、:hover/:selected 前源序让位选中红 #e94560）。
        // 无归属=不加类不染不设 title（无主留白，C2-5）；卡片视图（isCutoff 终止层）v1 不染留接口（决策①）。
        var factionOwnership = scene.factionOwnershipCache;
        if (factionOwnership && factionOwnership.factionId) {
            el.classList.add('faction-owned');
            // HJVP2.1 X2（W-C-1.5 (c) 案）：cache 自带 factionColor 优先，''=散列兜底（宪法 opts.color 兑现第二例·零新请求）
            el.style.setProperty('--faction-border', TerritoryColors.getFactionColor(factionOwnership.factionId, { color: factionOwnership.factionColor || '' }).color);
            el.dataset.factionId = String(factionOwnership.factionId);
            el.title = '归属：' + (factionOwnership.factionName || '');
        }

        var html =
            '<div class="map-node-icon ' + SceneRenderer.getIconClass(scene.sceneId, scene) + '">' +
                SceneRenderer.getNodeIcon(scene, hasChildren) +
            '</div>' +
            '<div class="map-node-name">' + scene.sceneName + '</div>';

        if (inReach && self.state.reachableSet) {
            html += '<div class="map-node-cost">' + self.state.reachableSet[scene.sceneId] + '辰</div>';
        }

        var atmosphere = self.getNodeAtmosphere(scene);
        if (atmosphere) {
            // ── HJVP2.3 Z3（C 类截断修·TD-HJVP23）：撤除 substring(0,20) 硬切——半截连接词机理
            // （地利 18~19 字时恰切出「；此」残段·离昭清单 Z3-1 字符级推演）。截断交由 CSS ellipsis
            // （map-window.css .map-node-desc max-width:140px+text-overflow:ellipsis 在场）——视觉截断
            // 不产生文本残段（修正 M2）；detail-atmosphere 侧栏多行设计不受影响整串呈现（存照不截断）。
            html += '<div class="map-node-desc">' + escapeHtml(atmosphere) + '</div>';
        }

        if (hasChildren) {
            html += '<div class="map-node-children-count">' + childCount + ' 个子场景</div>';
            // ★2026-10-27 交互 A（雷定）：单击不再直接 drill；提示从"点击进入"改"点击查看"。
            html += '<div class="map-node-enter-hint">点击查看 ›</div>';
        }

        if (isCurrent) {
            html += '<div class="current-marker"></div>';
        }

        el.innerHTML = html;
        if (scene.iconScale && Number(scene.iconScale) !== 1) {
            var iconEl = el.querySelector('.map-node-icon');
            if (iconEl) {
                iconEl.style.transform = 'scale(' + Number(scene.iconScale) + ')';
                iconEl.style.transformOrigin = 'center center';
            }
        }

        el.addEventListener('click', function() { self.onNodeClick(scene); });
        return el;
    },

    onNodeClick: function(scene) {
        this.state.selectedNodeId = scene.sceneId;
        // ★2026-10-27 交互 A（雷定）：单击任意节点 = 选中并开侧栏；
        //   「前往此地」/「展开内部」拆成侧栏两个动作，不再按 hasChildren 直接 switchView。
        this.renderSidebar(scene);
        this.refreshCanvasStyles();
    },

    renderSidebar: function(scene) {
        var sidebar = document.getElementById('mapSidebar');
        if (!sidebar) return;
        // ★2026-10-27 交互 A：单击节点即应看到侧栏（此前若用户手动关过侧栏，
        //   renderSidebar 只改 innerHTML 不解除 hidden，点击会"没反应"）。
        if (sidebar.classList.contains('hidden')) {
            sidebar.classList.remove('hidden');
            var sidebarToggle = document.getElementById('sidebarToggleBtn');
            if (sidebarToggle) sidebarToggle.style.display = 'none';
        }

        var thumb = SceneRenderer.getThumbnail(scene);
        var thumbUrl = thumb ? (/^https?:\/\//.test(thumb) ? thumb : ('/cg/' + thumb)) : '';
        var tags = (scene.sceneTags || []).map(function(t) {
            var map = { trading: '交易', quest: '任务', rest: '休憩', cultivation: '修炼', access_control: '关卡', info: '情报', social: '社交' };
            return map[t] || t;
        }).join('、');

        var safeId = scene.sceneId.replace(/'/g, "\\'");
        var depth = SceneRenderer.getDepth(scene) || 0;
        var standable = depth >= 4;                                   // D-6 P1.5：d4+ 可立足
        var hasChildren = SceneRenderer.getChildren(this.state.scenes, scene.sceneId).length > 0;
        var actions = '';
        if (standable) {
            actions += '<button class="btn-enter" onclick="MapWindow.enterScene(\'' + safeId + '\')">前往此地</button>';
        }
        if (hasChildren) {
            actions += '<button class="btn-expand" onclick="MapWindow.switchView(\'region\', \'' + safeId + '\')">展开内部</button>';
        }
        if (!actions) {
            actions = '<div class="detail-meta" style="margin-bottom:0;">此处不可立足、无内部设施</div>';
        }

        // ★D-7C（G2=乙）：平铺世界图点 d4 → 列 d5 城内地点 → 邀约。
        //   只读投影 + 复用主窗 movement-dialog；本窗口不发 HTTP 邀约（跨窗口通道）。
        var cityPlaces = '';
        if (this.state.currentView === 'world' && depth === 4) {
            var kids = SceneRenderer.getChildren(this.state.scenes, scene.sceneId);
            if (kids.length) {
                cityPlaces += '<div class="flat-city-title">城内地点（可邀约）</div>';
                kids.forEach(function(k) {
                    var kid = String(k.sceneId).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                    var name = String(k.sceneName || k.sceneId).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                    var label = escapeHtml(k.sceneName || k.sceneId);
                    cityPlaces += '<div class="flat-city-row">'
                        + '<span>' + label + '</span>'
                        + '<button class="btn-invite" onclick="MapWindow.inviteToScene(\'' + kid + '\', \'' + name + '\')">邀约</button>'
                        + '</div>';
                });
            }
        }

        sidebar.innerHTML =
            '<button class="sidebar-close-btn" onclick="MapWindow.toggleSidebar()" title="关闭侧边栏">✕</button>' +
            '<div class="sidebar-detail">' +
                '<h3>' + scene.sceneName + '</h3>' +
                (thumb ? '<div class="thumb-preview" style="background-image:url(' + thumbUrl + ')"></div>' : '') +
                '<div class="detail-atmosphere">' + escapeHtml(this.getNodeAtmosphere(scene)) + '</div>' +
                '<div class="detail-meta">' +
                    '<div>父路径：' + (scene.parentPath || '根场景') + '</div>' +
                    '<div>功能：' + (tags || '无') + '</div>' +
                '</div>' +
                actions +
                cityPlaces +
                (scene.sceneId !== this.state.currentSceneId && this.state.currentSceneId ?
                    (this.LEGACY_PATH_ENABLED
                        ? '<button class="btn-path" onclick="MapWindow.queryPath(\'' + safeId + '\')">查询最短路径</button>'
                        : '<button class="btn-path" disabled title="P5a：旧 571 边权路径与 D-4 成本不一致，已禁用；移动耗时见可达/节点辰数">旧边路径 · legacy（已禁用）</button>') : '') +
            '</div>' +
            '<div class="chronicle-section" id="chronicleSection">' +
                '<div class="chronicle-header" onclick="MapWindow.toggleChronicle()">' +
                    '<span class="chronicle-title">📜 此地往事</span>' +
                    '<span class="chronicle-toggle-icon" id="chronicleToggleIcon">▼</span>' +
                '</div>' +
                '<div class="chronicle-content" id="chronicleContent">' +
                    '<div class="chronicle-loading">加载中...</div>' +
                '</div>' +
            '</div>';

        // 异步加载 Chronicle 数据
        this.loadSceneChronicle(scene.sceneId);
    },

    loadSceneChronicle: function(sceneId) {
        var self = this;
        var gameId = self.state.gameId;
        if (!gameId) return;

        var contentEl = document.getElementById('chronicleContent');
        if (!contentEl) return;

        var saveId = self.state.saveId;
        if (!saveId) {
            contentEl.innerHTML = '<div class="chronicle-empty">预览模式下无此地往事</div>';
            return;
        }

        var url = '/api/games/' + gameId + '/chronicle/v2/timeline/scene?sceneId=' + encodeURIComponent(sceneId) + '&limit=10&saveId=' + encodeURIComponent(saveId);

        // ★P1：连续切换场景时旧请求可能后到 ⇒ 用自增序号丢弃过期回包
        //   （否则两条异步线（珠时间线 + 轨迹）都可能在切场景后把上一个场景的内容写回来）。
        self._chronicleSeq = (self._chronicleSeq || 0) + 1;
        var seq = self._chronicleSeq;
        var isStale = function() { return seq !== self._chronicleSeq; };

        // ★★P1 读侧②：`positionTrail` 是**存档字段**、不是珠（凝缩态不建珠）⇒
        //   既有的 `chronicle/v2/timeline/scene` 只读珠，永远等不到这条位移；
        //   必须用与观测台**同一个**只读 API 另取一次。
        //   ★带 token：该端点挂 `verifyToken`（读的是某个档的私有轨迹）。
        //   ★失败降级为空数组：这一块是**追加**信息，不许把既有"此地往事"拖成"加载失败"。
        var trailUrl = '/api/observatory/position-trail?gameId=' + encodeURIComponent(gameId) +
            '&saveId=' + encodeURIComponent(saveId) +
            '&sceneId=' + encodeURIComponent(sceneId) + '&limit=50';
        var token = (typeof getToken === 'function' ? getToken() : localStorage.getItem((window.APP_CONFIG?.KEYS?.TOKEN) || 'galgame_token')) || '';

        var trailPromise = fetch(trailUrl, { headers: token ? { 'Authorization': 'Bearer ' + token } : {} })
            .then(function(r) { return r.json(); })
            .then(function(j) {
                return (j && j.success && j.data && Array.isArray(j.data.trail)) ? j.data.trail : [];
            })
            .catch(function() { return []; });

        Promise.all([fetch(url).then(function(r) { return r.json(); }), trailPromise])
            .then(function(results) {
                if (isStale()) return;
                var result = results[0] || {};
                var trail = results[1] || [];
                // ★「最近从某处来到此地」：按 `toScene === 当前场景` 筛最新一条（纯函数，可单测）
                var latestArrival = pickLatestTrailToScene(trail, sceneId);
                var arrivalHtml = latestArrival ? buildTrailArrivalHtml(latestArrival) : '';

                var entries = result.success
                    ? ((result.data && result.data.timeline) || result.timeline || [])
                    : [];
                if (!result.success || !entries.length) {
                    // ★轨迹块**优先/独立**：即使珠时间线为空或失败，这条抵达轨迹也要显示
                    //   （它不在珠里——"暂无记录"只该描述"珠"，不该把它一起吞掉）。
                    contentEl.innerHTML = arrivalHtml +
                        '<div class="chronicle-empty">暂无记录</div>';
                    return;
                }

                var html = arrivalHtml;
                // ★#4：渲染收口到纯函数 `buildChronicleEntryHtml`（词表/判据/附言都在那里，
                //   本处只取数并拼接——避免"取数回调里藏渲染逻辑"再次漏掉某类珠）。
                entries.forEach(function(e) {
                    html += buildChronicleEntryHtml(e);
                });

                contentEl.innerHTML = html;
            })
            .catch(function(err) {
                if (isStale()) return;
                console.error('[MapWindow] loadSceneChronicle failed:', err);
                contentEl.innerHTML = '<div class="chronicle-empty">加载失败</div>';
            });
    },

    toggleChronicle: function() {
        var content = document.getElementById('chronicleContent');
        var icon = document.getElementById('chronicleToggleIcon');
        if (!content || !icon) return;

        var isHidden = content.style.display === 'none';
        if (isHidden) {
            content.style.display = 'block';
            icon.textContent = '▼';
        } else {
            content.style.display = 'none';
            icon.textContent = '▶';
        }
    },

    /**
     * ★D-7C：平铺世界图 d4→d5 邀约入口。
     * 本窗口只广播事件（跨窗口通道），由主窗复用 movement-dialog 打开同一邀请弹层；
     * 不在本窗口发 HTTP /invite（避免第二套写口）。
     */
    inviteToScene: function(targetSceneId, targetSceneName) {
        if (!targetSceneId) return;
        try { console.log('[D7C-邀约-发起]', targetSceneId, targetSceneName || ''); } catch (_) {}
        if (window.MapChannel && this.state.saveId) {
            window.MapChannel.broadcast('invite-request', {
                targetSceneId: targetSceneId,
                targetSceneName: targetSceneName || '',
                saveId: this.state.saveId,
                gameId: this.state.gameId,
                source: 'world-map-d7c'
            });
        } else {
            alert('请从主窗口打开地图，才能发起邀约（跨窗口通道未就绪）');
        }
    },

    enterScene: function(targetSceneId) {
        var self = this;
        if (!self.state.saveId) {
            console.log('[MapWindow] 预览模式，不支持场景移动');
            return;
        }

        // === 旧机制（已注释，2026-07-10）===
        // 原逻辑：地图窗口直接 POST /move 移动场景 → 通知 opener → window.close()
        // 问题：与实时同步通道冲突，且关闭窗口违背"伴随窗口"定位
        //
        // var token = (typeof getToken === 'function' ? getToken() : localStorage.getItem((window.APP_CONFIG?.KEYS?.TOKEN) || 'galgame_token')) || '';
        // fetch('/api/user/saves/' + self.state.saveId + '/move', { ... })
        // .then(function(result) {
        //     if (result.success) {
        //         var openerGame = window.opener && window.opener.parentGame;
        //         var parentGame = window.parent && window.parent.parentGame;
        //         if (openerGame && openerGame.onSceneMoved) { ... }
        //         window.close();
        //     }
        // });

        // === 新机制：通过 BroadcastChannel 通知主窗口执行移动 ===
        // 主窗口订阅 navigate-request → moveToScene(targetSceneId) → scene-moved 广播回来 → map-window 自动更新
        if (window.MapChannel) {
            window.MapChannel.broadcast('navigate-request', {
                targetSceneId: targetSceneId
            });
            // 关闭侧边栏，让用户看到地图的全貌
            self.closeSidebar();
        } else {
            console.warn('[MapWindow] MapChannel 未初始化，无法请求场景导航');
        }
    },

    closeSidebar: function() {
        var sidebar = document.getElementById('mapSidebar');
        if (sidebar && !sidebar.classList.contains('hidden')) {
            sidebar.classList.add('hidden');
            var toggleBtn = document.getElementById('sidebarToggleBtn');
            if (toggleBtn) toggleBtn.style.display = 'block';
        }
    },

    // 地图窗口 header 时间格式化：worldTime.hour 是后端维护的时辰索引（0–11），
    // 前端不换算，优先显示后端已算好的 celestial.hour.branch。
    _formatMapTime: function(wt) {
        if (!wt) return '未知时间';
        var year = wt.year || 1;
        var month = wt.month || 1;
        var day = wt.day || 1;
        var hour = parseInt(wt.hour, 10) || 0;
        var shichenNames = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
        var seasonNames = ['春', '夏', '秋', '冬'];
        var branchFromBackend = this.state.celestialData?.layers?.hour?.branch;
        var shichen = branchFromBackend || shichenNames[hour % 12] || '辰';
        var season = seasonNames[Math.floor((month - 1) / 3)] || '春';
        return year + '年 ' + season + ' ' + day + '日 ' + shichen + '时';
    },

    updateHeader: function() {
        var wt = this.state.worldTime || {};
        var timeStr = this._formatMapTime(wt);
        var timeEl = document.getElementById('mapHeaderTime');
        var locEl = document.getElementById('mapHeaderLocation');
        if (timeEl) timeEl.textContent = '🗓️ ' + timeStr + ' | 🌤️ ' + (this.state.weather || '晴');
        if (locEl) {
            // ★TD-20261231-UI-FINAL 批 1：顶栏显示场景名（查 state.scenes；缺失回落原 sceneId），不再裸露原始 id 路径
            var curId = this.state.currentSceneId || '';
            var curScene = curId && this.state.scenes
                ? this.state.scenes.find(function(s) { return s && s.sceneId === curId; })
                : null;
            var locName = (curScene && curScene.sceneName) ? curScene.sceneName : (curId || '未知');
            locEl.textContent = '📍 当前：' + locName;
        }
    },

    // ★TD-20261231-UI-FINAL 批 2：顶栏快捷回世界图按钮显隐（world 隐藏，非 world 显示）
    updateWorldButton: function() {
        var btn = document.getElementById('mapWorldBtn');
        if (!btn) return;
        btn.style.display = (this.state.currentView === 'world') ? 'none' : '';
    },

    renderBreadcrumb: function() {
        var el = document.getElementById('mapBreadcrumb');
        if (!el) return;

        if (this.state.currentView === 'world') {
            el.innerHTML = '<span class="crumb-active">九丘总览</span>';
        } else {
            var self = this;
            var region = self.state.scenes.find(function(s) { return s.sceneId === self.state.currentRegionId; });
            el.innerHTML =
                '<span class="crumb-link" onclick="MapWindow.switchView(\'world\')">九丘总览</span>' +
                '<span class="crumb-sep">/</span>' +
                '<span class="crumb-active">' + (region ? region.sceneName : self.state.currentRegionId) + '</span>';
        }
    },

    clearSidebar: function() {
        var sidebar = document.getElementById('mapSidebar');
        if (sidebar) {
            sidebar.innerHTML = '<button class="sidebar-close-btn" onclick="MapWindow.toggleSidebar()" title="关闭侧边栏">✕</button><div class="sidebar-placeholder"><div class="icon">🗺️</div><div>点击地图节点查看详情</div></div>';
        }
    },

    toggleSidebar: function() {
        var sidebar = document.getElementById('mapSidebar');
        var toggleBtn = document.getElementById('sidebarToggleBtn');
        if (!sidebar) return;

        var isHidden = sidebar.classList.contains('hidden');
        if (isHidden) {
            sidebar.classList.remove('hidden');
            if (toggleBtn) toggleBtn.style.display = 'none';
        } else {
            sidebar.classList.add('hidden');
            if (toggleBtn) toggleBtn.style.display = 'block';
        }
    },

    refreshCanvasStyles: function() {
        var selectedId = this.state.selectedNodeId;
        // ★P1-1（D-7C 反核）：flat 节点不挂 `.map-node`（避免吃大卡样式），故查询扩到 `.flat-world-node`。
        var nodes = document.querySelectorAll('.map-node, .flat-world-node');
        for (var i = 0; i < nodes.length; i++) {
            var n = nodes[i];
            if (n.dataset.sceneId === selectedId) {
                n.classList.add('selected');
            } else {
                n.classList.remove('selected');
            }
        }
    },

    // ===== 时辰氛围与天气视觉层 =====

    getCurrentHour: function() {
        var hour = this.state.worldTime && this.state.worldTime.hour;
        return (hour === undefined || hour === null) ? 0 : (parseInt(hour, 10) || 0);
    },

    getNodeAtmosphere: function(scene) {
        // ── HJVP2.3 Z1（A 类 #1/#3 三统·TD-HJVP23）：主读后端合成值 currentAtmosphere ──
        // 此刻语义唯一真相源=TimeEngine.getHourAtmosphere 内核直出（场景列表/detail 口附字段·前端零复刻
        // 连接词——禁令见 TD-HJVP23）。缺失窗口（旧缓存/预览模式无 hour/后端未出值）回落 override→default
        // 两级兜底：兜底只读后端文档字段、不拼接连接词，不构成第二真相源；降级窗口内节点显示基调值，
        // 与 A 类定音的偏差仅存在于后端未出值窗口（如实存照）。
        if (scene && scene.currentAtmosphere) return scene.currentAtmosphere;
        var hour = this.getCurrentHour();
        var atm = scene && scene.hourlyAtmosphere;
        if (!atm) return '';
        if (atm.override) {
            var v = atm.override[hour] != null ? atm.override[hour] : atm.override[String(hour)];
            if (v) return v;
        }
        return atm.default || '';
    },

    // 场景效果开关（天气粒子/色调层/夜晚滤镜）
    getSceneEffects: function() {
        var defaults = { sceneTint: false, sceneLighting: true, sceneParticles: true };
        try {
            var raw = localStorage.getItem('dhjq.sceneEffects');
            if (raw) return Object.assign({}, defaults, JSON.parse(raw));
        } catch (e) {}
        return Object.assign({}, defaults);
    },

    clearWeatherLayer: function() {
        var layer = document.getElementById('weatherLayer');
        if (layer) WeatherRenderer.clear(layer);
    },

    // 渲染天气：氛围层 + 粒子由共享 WeatherRenderer 处理，
    // 地图窗口额外叠加夜晚渐变与 canvas 滤镜。
    renderWeather: function() {
        var layer = document.getElementById('weatherLayer');
        if (!layer) return;
        var effects = this.getSceneEffects();
        var code = this.state.weatherCode || 'clear';
        var hour = this.getCurrentHour();
        // worldTime.hour 是后端维护的时辰索引（0–11），可直接用于夜晚判断
        var hourIndex = hour % 12;

        // 共享渲染器：应用天气色调层 + 生成 DOM 粒子
        WeatherRenderer.render(layer, code, {
            particlesEnabled: effects.sceneParticles
        });

        // 地图窗口特有：夜晚渐变层
        if (effects.sceneLighting && (hourIndex <= 4 || hourIndex === 11)) {
            layer.classList.add('weather-night');
        }

        // canvas 夜晚滤镜
        var canvas = document.getElementById('mapCanvas');
        if (canvas) {
            canvas.classList.toggle('map-canvas-tinted', effects.sceneTint && (hourIndex <= 4 || hourIndex === 11));
        }
    },

    animateMovePath: function(fromSceneId, toSceneId) {
        if (!fromSceneId || !toSceneId || fromSceneId === toSceneId) return;
        this.state.moveHighlight = { from: fromSceneId, to: toSceneId, expire: Date.now() + 3000 };
        this.renderCanvas();
        var self = this;
        setTimeout(function() {
            if (self.state.moveHighlight && self.state.moveHighlight.expire <= Date.now()) {
                self.state.moveHighlight = null;
                self.renderCanvas();
            }
        }, 3100);
    },

    isMoveEdge: function(sourceId, targetId) {
        var mh = this.state.moveHighlight;
        return !!mh && mh.from === sourceId && mh.to === targetId;
    },

    isPathEdge: function(sourceId, targetId) {
        var path = this.state.pathHighlight;
        if (!path || path.length < 2) return false;
        var si = path.indexOf(sourceId);
        var ti = path.indexOf(targetId);
        return si >= 0 && ti >= 0 && Math.abs(si - ti) === 1;
    },

    goBack: function() {
        if (this.state.currentView === 'region' && this.state.currentRegionId) {
            var parts = this.state.currentRegionId.split('/');
            parts.pop();
            var parentId = parts.join('/');
            if (parentId) {
                this.switchView('region', parentId);
            } else {
                this.switchView('world');
            }
        } else {
            this.switchView('world');
        }
    },

    // ===== 卡片视图（终止层子场景网格） =====
    renderCardGrid: function(nodes) {
        var self = this;
        var canvas = document.getElementById('mapCanvas');
        canvas.innerHTML = '';

        // 隐藏侧边栏和面板
        self.closeSidebar();
        var toggleBtn = document.getElementById('sidebarToggleBtn');
        if (toggleBtn) toggleBtn.style.display = 'none';
        var reachPanel = document.getElementById('reachPanel');
        if (reachPanel) reachPanel.style.display = 'none';
        var pathPanel = document.getElementById('pathPanel');
        if (pathPanel) pathPanel.style.display = 'none';

        var grid = document.createElement('div');
        grid.className = 'card-grid-overlay';
        grid.id = 'cardGridOverlay';

        nodes.forEach(function(scene) {
            grid.appendChild(self.buildCard(scene));
        });

        canvas.appendChild(grid);

        self.renderLegend(nodes); // W-C1 衍生#2 落地（总指挥裁决 2026-08-28）：卡片视图图例随卡片刷新
    },

    buildCard: function(scene) {
        var self = this;
        var card = document.createElement('div');
        card.className = 'scene-card';
        if (scene.sceneId === self.state.currentSceneId) {
            card.classList.add('current');
        }

        var thumb = SceneRenderer.getThumbnail(scene);
        var thumbUrl = thumb ? (/^https?:\/\//.test(thumb) ? thumb : ('/cg/' + thumb)) : '';
        var tags = (scene.sceneTags || []).map(function(t) {
            var map = { trading: '交易', quest: '任务', rest: '休憩',
                        cultivation: '修炼', access_control: '关卡',
                        info: '情报', social: '社交' };
            return map[t] || t;
        }).join('、');

        card.innerHTML =
            (thumb ? '<div class="card-thumb" style="background-image:url(' + escapeHtml(thumb) + ')"></div>'
                   : '<div class="card-thumb card-thumb-empty"></div>') +
            '<div class="card-body">' +
                '<div class="card-name">' + escapeHtml(scene.sceneName) + '</div>' +
                (tags ? '<div class="card-tags">' + escapeHtml(tags) + '</div>' : '') +
                '<div class="card-desc">' + escapeHtml(
                    // HJVP23 Z3 延伸刀：撤 substring(0,30)——30 字切点会留「…；」半截连接词残段
                    // （合成串={地利}；此刻{天时}，L=28~29 时切出「…；」）。整串入 DOM，截断交 CSS ellipsis
                    // （map-window.css .card-desc 四件套，照 .map-node-desc :172-180 同范式）。
                    self.getNodeAtmosphere(scene)
                ) + '</div>' +
            '</div>';

        card.addEventListener('click', function() {
            self.enterScene(scene.sceneId);
        });

        return card;
    },

    // ===== 可达范围 =====
    queryReachable: function() {
        var self = this;
        var currentSceneId = self.state.currentSceneId;
        if (!currentSceneId || !self.state.gameId) {
            document.getElementById('reachResult').innerHTML = '<div class="reach-empty">无当前位置，无法查询</div>';
            return;
        }
        var input = document.getElementById('reachInput');
        var maxTimeCost = parseInt(input.value) || 2;
        if (maxTimeCost < 1) maxTimeCost = 1;
        if (maxTimeCost > 360) maxTimeCost = 360;

        var url = '/api/games/' + encodeURIComponent(self.state.gameId) +
                  '/scenes/' + encodeURIComponent(currentSceneId) +
                  '/reachable?maxTimeCost=' + maxTimeCost + '&maxDepth=5';

        document.getElementById('reachResult').innerHTML = '<div class="reach-loading">查询中...</div>';

        fetch(url).then(function(r) { return r.json(); }).then(function(result) {
            var reachable = (result.data && result.data.reachable) || [];
            self.state.reachableSet = {};
            reachable.forEach(function(item) {
                self.state.reachableSet[item.sceneId] = item.totalTimeCost;
            });
            self.renderCanvas();
            self.renderReachResult(reachable, maxTimeCost);
        }).catch(function(err) {
            document.getElementById('reachResult').innerHTML = '<div class="reach-error">查询失败: ' + escapeHtml(err.message) + '</div>';
        });
    },

    renderReachResult: function(reachable, maxTimeCost) {
        var html;
        if (reachable.length === 0) {
            html = '<div class="reach-empty">' + maxTimeCost + '辰内无可达场景</div>';
        } else {
            html = '<div class="reach-count">' + reachable.length + ' 处可达（' + maxTimeCost + '辰内）</div>';
            html += '<div class="reach-list">';
            reachable.slice(0, 10).forEach(function(item) {
                html += '<div class="reach-item" data-scene-id="' + escapeHtml(item.sceneId) + '">' +
                    '<span class="reach-item-name">' + escapeHtml(item.sceneId) + '</span>' +
                    '<span class="reach-item-cost">' + item.totalTimeCost + '辰</span>' +
                '</div>';
            });
            if (reachable.length > 10) {
                html += '<div class="reach-more">...还有 ' + (reachable.length - 10) + ' 处</div>';
            }
            html += '</div>';
        }
        document.getElementById('reachResult').innerHTML = html;
    },

    clearReach: function() {
        this.state.reachableSet = null;
        this.renderCanvas();
        document.getElementById('reachResult').innerHTML = '';
    },

    // ===== 最短路径 =====
    queryPath: function(targetSceneId) {
        var self = this;
        if (!this.LEGACY_PATH_ENABLED) {
            this.showPathPanel('旧边路径 · legacy（已禁用）',
                '<div class="path-unreachable">P5a：路径面板使用旧 571 边权，与 D-4 成本不一致，已禁用查询。<br>移动耗时以可达/节点辰数为准。</div>');
            return;
        }
        var fromId = self.state.currentSceneId;
        if (!fromId || !self.state.gameId) return;
        if (fromId === targetSceneId) return;

        var url = '/api/games/' + encodeURIComponent(self.state.gameId) +
                  '/scenes/' + encodeURIComponent(fromId) +
                  '/path/' + encodeURIComponent(targetSceneId) + '?maxDepth=5';

        fetch(url).then(function(r) { return r.json(); }).then(function(result) {
            var data = result.data || result;
            if (!data.path) {
                self.showPathPanel('路径不可达', '<div class="path-unreachable">五层深度内无法到达该场景</div>');
                return;
            }
            self.state.pathHighlight = data.path;
            self.renderCanvas();
            self.renderPathResult(data);
        }).catch(function(err) {
            self.showPathPanel('查询失败', '<div class="path-error">' + escapeHtml(err.message) + '</div>');
        });
    },

    renderPathResult: function(data) {
        var self = this;
        var sceneNames = data.path.map(function(id) {
            var s = self.state.scenes.find(function(x) { return x.sceneId === id; });
            return s ? s.sceneName : id;
        });
        var html = '<div class="path-cost">总耗时：' + data.totalTimeCost + '辰 · ' + data.path.length + '段</div>';
        html += '<div class="path-list">';
        sceneNames.forEach(function(name, i) {
            html += '<div class="path-step">' +
                '<span class="path-step-num">' + (i + 1) + '</span>' +
                '<span class="path-step-name">' + escapeHtml(name) + '</span>' +
            '</div>';
            if (i < sceneNames.length - 1) {
                html += '<div class="path-arrow">↓</div>';
            }
        });
        html += '</div>';
        var title = sceneNames[0] + ' → ' + sceneNames[sceneNames.length - 1];
        self.showPathPanel(title, html);
    },

    showPathPanel: function(title, bodyHtml) {
        var panel = document.getElementById('pathPanel');
        if (!panel) return;
        document.getElementById('pathTitle').textContent = title;
        document.getElementById('pathBody').innerHTML = bodyHtml;
        panel.style.display = 'block';
    },

    clearPath: function() {
        this.state.pathHighlight = null;
        this.renderCanvas();
        document.getElementById('pathPanel').style.display = 'none';
    }
};

// ★测试专用导出（浏览器无 `module` ⇒ 天然跳过）：让"非移动分支必须渲染 flesh 末行/凝缩徽章"
//   这条**前端渲染判据**可以在后端 jest 里被红/绿验证——否则该病只能靠人工开图看。
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        buildChronicleEntryHtml: buildChronicleEntryHtml,
        chronicleFleshTail: chronicleFleshTail,
        // ★TD-20261019-MOVEFLOW-NARRATIVE §十五 甲方案 B 面：各息叙事渲染纯函数
        //   （按 phase 分组 / AI 与规则可辨 / 默认折叠）。前端无 jest ⇒ 抽出才好红/绿；
        //   与 `movement-dialog.js` 的副本**逐字相同**，由 movement-narrative-segment-render 锚比对。
        MOVEMENT_SEGMENT_PHASES: MOVEMENT_SEGMENT_PHASES,
        movementSegmentOrigin: movementSegmentOrigin,
        groupMovementSegments: groupMovementSegments,
        summarizeMovementSegments: summarizeMovementSegments,
        buildMovementSegmentsHtml: buildMovementSegmentsHtml,
        // ★P1 读侧②：位移轨迹的「最新一条」筛选与渲染（纯函数；前端无 jest，抽出才好红/绿）
        pickLatestTrailToScene: pickLatestTrailToScene,
        buildTrailArrivalHtml: buildTrailArrivalHtml,
        trailArrivalOwnerLabel: trailArrivalOwnerLabel,
        trailArrivalTimeText: trailArrivalTimeText,
        trailArrivalSceneName: trailArrivalSceneName
    };
}
