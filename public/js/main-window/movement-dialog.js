/**
 * 移动辰珠「弹出对话框」（movement-dialog.js）
 *
 * 依据：TD-20260915-MOVEMENT-UI（B1 前端接线批）§S1/S2/S3/S4
 * 定音 D-2（2026-09-15）：「学习 agent 里弹出对话框选择的思路……其本质就是要驱动我们的接口。」
 *
 * 本模块只做三件事：
 *   ① S3 对话框组件（复用 character-chronicle/index.js 的 overlay 范式·不引第三方库）
 *   ② S1 玩家主动：相邻场景 → 同行分岔（邀请在场角色 / 独自前往 / 自定义输入）
 *   ③ S2 NPC 主动：封珠后带 sceneId 的去向意向 → 我跟你一起去 / 你去吧 / 自定义输入
 * 并统一承担 S4 同行结果呈现与 V4「失败必须响亮」。
 *
 * 铁律：
 *   - 本模块**不 import** panels.js / dialogue-service.js（避免成环）；需要它们时用**动态 import**
 *     （二者也是本模块的 caller，静态 import 会造循环依赖）。
 *   - 前端**不指定**对话珠标识（S2-3 非全知：去向只挂在共享/场景珠上，前端无从判别）。
 *     本文件全篇**不出现**该内部字段名的字面量，V7 源码锚据此断言。
 *   - 呈现一律**用名非 ID**（判例「用名非ID」）；珠 id 只取后 8 位。
 */

import { movementApi, chronicleApi, sceneApi } from './api.js?v=84';
import { state, setState } from './state.js?v=84';

const OVERLAY_ID = 'movement-dialog-overlay';

// 模块级对话框上下文（同一时刻只有一个弹层）
// { title, message, tone, options[], customEnabled, customHint, customValue, busy, onClose }
let ctx = null;
let escHandler = null;

// ===== 工具 =====

function escapeHtml(text) {
    return String(text == null ? '' : text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** 从 apiRequest 抛出的 / 后端 message 里取玩家可读文案（V4 失败必须响亮） */
function messageOf(error) {
    const raw = error && error.message ? String(error.message) : '';
    return raw || '操作失败，请稍后重试';
}

/** 在场角色归一化：用名非 ID，去重，剔除占位/空项
 *  ★对外开放（TD-20261019-MOVEFLOW-NARRATIVE 乙-3）：展开态层要用**同一份**在场角色口径
 *    （"谁可以同行"只能有一个判据，否则两层会给出不同的候选集） */
export function presentCharacters() {
    const raw = Array.isArray(state.characters) ? state.characters : [];
    const out = [];
    const seen = new Set();
    for (const c of raw) {
        if (!c) continue;
        const id = c._id || c.id || c.characterId || '';
        if (!id || seen.has(id)) continue;
        const name = c.name || c.characterName || '';
        if (!name) continue;            // 无名字的占位项不上弹窗（用名非 ID 的底线：宁可少一个可选项）
        seen.add(id);
        out.push({ id, name });
    }
    return out;
}

/** id → 角色名（取不到时回落到 id 后 8 位，避免整串内部 id 呈现） */
function characterNameOf(characterId) {
    if (!characterId) return '';
    const raw = Array.isArray(state.characters) ? state.characters : [];
    const hit = raw.find(c => c && (c._id || c.id || c.characterId) === characterId);
    const name = hit && (hit.name || hit.characterName);
    return name || String(characterId).slice(-8);
}

/**
 * 当前场景在 worldState/state 两个口径下的场景 id。
 * 后端 `invite` 判 `fromScene === destination` 用 worldState.currentLocation，
 * `respond` 用 worldState.currentLocation || 对话珠 sceneId ⇒ 取并集更稳。
 */
function currentSceneId() {
    return state.currentSceneId
        || state.save?.data?.worldState?.currentLocation
        || state.save?.worldState?.currentLocation
        || '';
}

/**
 * ★S1（批三 MOVEMENT-TRUST）：**每次用户动作**生成一个请求幂等键。
 *
 * 语义：同一 id 重发（网络重试 / 用户点"再试一次"）⇒ 后端只落**一颗**珠（`deduped:true` + 同 entryId）。
 * ⇒ id 必须**按用户动作**生成：首次点击生成，**重试沿用**（见 runInvite/runRespondChoice 的 requestId 形参）。
 * ★对外开放（TD-20261019-MOVEFLOW-NARRATIVE 乙-3）：交互通道（`/open`）要用**同一个**
 *   幂等键口径 —— 同一次用户动作先打 `/open`、凝缩/失败再回落 `/invite`，**两跳共用一个 id**
 *   ⇒ 后端 sparse unique 键下"写成功后响应丢了"的重投不会落第二颗珠。
 *   放弃的方案：在 movement-layer 里另写一个 id 生成器 —— 前缀/格式一漂移，后端就当成两个动作。
 */
export function newClientRequestId() {
    try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return `mvreq_${crypto.randomUUID()}`;
        }
    } catch (_) { /* 降级到时间+随机 */ }
    return `mvreq_${Date.now()}_${Math.floor(Math.random() * 1e9)}`;
}

/**
 * ★N1/N5 元锚闸门：给每个选项补齐**消费者**（onSelect）。
 *
 * 语义：一个被渲染出来的按钮，点击后必须**至少**产生一种可观测后果——
 *   ① 发起请求（`onSelect` 内部驱动接口）；或 ② 关闭弹层（`closeMovementDialog`）。
 * 缺 onSelect 的选项在此补 ②（"点了就关"是 S1-2② 对"我再想想"等确认项的既定语义）。
 * ⇒ 结构上不可能再出现「点了什么都不发生」的死按钮。
 *
 * @param {Array} options
 * @returns {Array} 全部带 onSelect 的选项
 */
function withConsumers(options) {
    const list = Array.isArray(options) ? options : [];
    return list.map((opt) => {
        if (!opt || typeof opt !== 'object') return opt;
        if (typeof opt.onSelect === 'function') return opt;
        return { ...opt, onSelect: () => closeMovementDialog() };
    });
}

// ══════════════════════════════════════════════════════════════════════
// ★★TD-20261019-MOVEFLOW-NARRATIVE §十五「甲方案」A 面 · 各息叙事真的显示出来
//
// 【做了什么】移动结束后的摘要弹窗里，把 `movementMeta.segments[]`（5 段前后）渲染成
//   「按 phase 分组 · 每段标来源 · 默认折叠」的块，插在说明行与选项之间。
//
// 【为什么】P0 查实 + 雷 2026-10-19 实测原话：「前端的交互几乎也没有展示……确定移动辰珠
//   展开了吗？」——旧版 `showMovementResult` 只显示 `breathCount`/`participants`/`entryId`，
//   **一个字都没用到 `segments[].text`**：后端已写好的 5 段叙事，在体验层等于不存在。
//
// 【为什么这么选（放弃了什么）】
//   ① 段渲染抽成**纯函数**再接线（`buildMovementSegmentsHtml`）：本仓前端无 jest，
//      纯函数是让"5 段逐字出现在 HTML 里 / 奇偶来源可辨 / 按 phase 分组"能被红绿验证的最小改动
//      （先例 = map-window.js 的 `buildChronicleEntryHtml`）。
//   ② ★回包**不透传 segments**（`routes/movement.js buildBeadPayload` 只挑
//      entryId/breathCount/participants/纳象/凝缩五个键）⇒ 光加渲染，真机上永远是空块。
//      故这里补一次**只读**回取：拿 `entryId` 走既有的 `/chronicle/v2/beads?entryIds=`。
//      放弃的两个方案：
//        · 改 `buildBeadPayload` 加透传 —— 那是后端改动，**本批硬约束只许改前端两处**，
//          且改完还要重启后端（PID 8844）才能生效 ⇒ 留给下一手（见回执 §四）。
//        · 按"当前场景 + 时间窗"猜刚落的珠 —— 会撞上同辰多珠，取错一颗就是**显示错的叙事**。
//      回取失败一律**静默降级**（console.warn）：它只是这一块附加信息，不许把行程结果拖成错误。
//   ③ 弹窗里不放"AI 写的/规则写的"之外的判断（比如"这段写得好不好"）—— 那是 P3 实测的事。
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

// ★纯函数对外暴露（供 jest 切片 eval 后取用；浏览器侧不消费这些导出）
export {
    MOVEMENT_SEGMENT_PHASES,
    movementSegmentOrigin,
    groupMovementSegments,
    summarizeMovementSegments,
    buildMovementSegmentsHtml
};

// ===== S3 · 弹层本体 =====

/**
 * 打开移动对话框
 * @param {Object} options
 * @param {string} options.title          标题行
 * @param {string} [options.message]      说明行（文案可含角色原话）
 * @param {string} [options.tone]         'info' | 'error' ⇒ error 走红字
 * @param {Array}  options.options        [{ id, label, hint?, danger?, onSelect: async (el, ctx) => {} }]
 * @param {boolean}[options.customEnabled]是否展开自定义输入框（S3 选项③）
 * @param {string} [options.customHint]   输入框 placeholder
 * @param {string} [options.customValue]  输入框初值
 * @param {Array}  [options.segments]     ★甲方案：各息叙事段（`movementMeta.segments` 形状）；
 *                                        缺省 [] ⇒ 不渲染该块（既有弹层行为逐字不变）
 * @param {Function}[options.onClose]     关闭回调（取消 = 不移动、不邀请）
 */
export function openMovementDialog({
    title,
    message = '',
    tone = 'info',
    options = [],
    customEnabled = false,
    customHint = '',
    customValue = '',
    segments = [],
    footText = '',
    onClose = null
} = {}) {
    closeMovementDialog();
    ctx = {
        title: title || '',
        message: message || '',
        tone,
        // ★N1/N5 元锚（TD-20260915-MOVEMENT-UI §六）：**每个渲染出来的选项都必须有消费者**。
        //   此处是唯一兜底闸门：任何没有 onSelect 的选项都被补上「点击即关闭弹层」这个
        //   最小可观测副作用 ⇒ **死选项在此结构上不可能被渲染出去**（判例「死选项」家族）。
        //   P3 反核 N1：先前 `echo-*` 分支无 onSelect ⇒ 点了不动的按钮（accept_counter/ack/think）。
        options: withConsumers(options),
        customEnabled: !!customEnabled,
        customHint: customHint || '说点什么…',
        customValue: customValue || '',
        // ★甲方案 A 面：只存数组、不存渲染后的 HTML —— 段可能在弹层已打开后才到
        //   （见 `hydrateSegmentsFromChronicle`），存数组才能让它走同一条 render() 通道。
        segments: Array.isArray(segments) ? segments : [],
        busy: false,
        footText: footText || '',
        onClose: typeof onClose === 'function' ? onClose : null
    };
    const overlayEl = document.createElement('div');
    overlayEl.id = OVERLAY_ID;
    overlayEl.className = 'movement-dialog-overlay';
    overlayEl.innerHTML = '<div class="movement-dialog-modal" role="dialog" aria-modal="true" aria-label="移动同行"></div>';
    document.body.appendChild(overlayEl);

    // 背景点击关闭（点弹窗本体不关）——照 character-chronicle/index.js:154 范式
    overlayEl.addEventListener('click', (e) => {
        if (e.target === overlayEl) closeMovementDialog();
    });

    escHandler = (e) => {
        if (e.key === 'Escape') {
            e.stopPropagation();
            closeMovementDialog();
        }
    };
    document.addEventListener('keydown', escHandler, true);

    render();
    focusFirstOption();
}

/** 关闭弹层（幂等）。取消 = 不移动、不邀请（D-2「弹出对话框 ≠ 强制选择」） */
export function closeMovementDialog() {
    const overlayEl = document.getElementById(OVERLAY_ID);
    if (escHandler) {
        document.removeEventListener('keydown', escHandler, true);
        escHandler = null;
    }
    if (overlayEl && overlayEl.parentNode) {
        overlayEl.parentNode.removeChild(overlayEl);
        const onClose = ctx && ctx.onClose;
        ctx = null;
        // 只在"确实关掉了自己那层"时才回调，避免叠层时旧层误触发新层回调
        if (typeof onClose === 'function') {
            try { onClose(); } catch (_) { /* 静默：关闭回调不阻塞关闭 */ }
        }
        return;
    }
    ctx = null;
}

/** 是否已打开 */
export function isMovementDialogOpen() {
    return !!document.getElementById(OVERLAY_ID);
}

function focusFirstOption() {
    const overlayEl = document.getElementById(OVERLAY_ID);
    if (!overlayEl) return;
    const target = overlayEl.querySelector('.movement-dialog-opt') || overlayEl.querySelector('.movement-dialog-close');
    if (target && typeof target.focus === 'function') target.focus();
}

function render() {
    const overlayEl = document.getElementById(OVERLAY_ID);
    // 弹层已被关掉 ⇒ 视为陈旧渲染，丢弃（不重建，避免用户取消后弹窗"复活"）
    if (!ctx || !overlayEl) return;
    const modal = overlayEl.querySelector('.movement-dialog-modal');
    if (!modal) return;

    const optionsHtml = ctx.options.map((opt, i) => `
        <button class="movement-dialog-opt${opt.danger ? ' is-danger' : ''}"
                type="button"
                data-choice="${escapeHtml(opt.id || `opt${i}`)}">
            <span class="movement-dialog-opt-label">${escapeHtml(opt.label || '')}</span>
            ${opt.hint ? `<span class="movement-dialog-opt-hint">${escapeHtml(opt.hint)}</span>` : ''}
        </button>
    `).join('');

    const customHtml = ctx.customEnabled ? `
        <div class="movement-dialog-custom">
            <input class="movement-dialog-input" type="text"
                   placeholder="${escapeHtml(ctx.customHint)}"
                   value="${escapeHtml(ctx.customValue)}"
                   aria-label="自定义输入">
            <button class="movement-dialog-submit" type="button" data-custom-submit>就说这句</button>
        </div>
    ` : '';

    // ★甲方案 A 面：各息叙事块（纯函数产出；无段 ⇒ ''，此弹层与旧版逐字一致）
    //   放在说明行之后、选项之前：先看"这一辰写了什么"，再选"要不要再走一段"。
    const segmentsHtml = (Array.isArray(ctx.segments) && ctx.segments.length)
        ? buildMovementSegmentsHtml(ctx.segments)
        : '';

    modal.innerHTML = `
        <header class="movement-dialog-head">
            <div class="movement-dialog-title">${escapeHtml(ctx.title)}</div>
            <button class="movement-dialog-close" type="button" aria-label="关闭">✕</button>
        </header>
        ${ctx.message ? `<div class="movement-dialog-msg${ctx.tone === 'error' ? ' is-error' : ''}">${escapeHtml(ctx.message)}</div>` : ''}
        ${segmentsHtml}
        <div class="movement-dialog-options">${optionsHtml}</div>
        ${customHtml}
        <div class="movement-dialog-foot">${escapeHtml(ctx.footText || '点背景或按 Esc 可先不决定')}</div>
    `;

    bindDialogEvents(modal);
}

function bindDialogEvents(modal) {
    const closeBtn = modal.querySelector('.movement-dialog-close');
    if (closeBtn) closeBtn.addEventListener('click', () => closeMovementDialog());

    modal.querySelectorAll('.movement-dialog-opt').forEach(btn => {
        btn.addEventListener('click', () => {
            const choice = btn.dataset.choice;
            const option = ctx && ctx.options.find(o => (o.id || '') === choice);
            if (!option || ctx.busy) return;
            if (typeof option.onSelect === 'function') option.onSelect(btn, ctx);
        });
    });

    const input = modal.querySelector('.movement-dialog-input');
    if (input) {
        // S3-2：Enter 提交（提交按钮本身是一个 option，走同一 onSelect 通道；Esc 已由捕获阶段统一处理）
        input.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            const btn = modal.querySelector('.movement-dialog-opt');
            if (btn && !btn.disabled) btn.click();
        });
    }
}

/**
 * 清掉**本次请求所属那层**弹层的忙态。
 * ★必须用 `ownCtx` 比对：refuse/ask 分支会在同一 tick 内 `openMovementDialog()` 换一层新弹层
 *   （新 ctx），此时旧请求的 finally 若直接 setBusy(false)，就会把**新弹层的选项重渲染掉**
 *   （真机实测抓获：V2e「我再想想」整排选项消失）。只清自己那层，陈旧请求不得碰新弹层。
 */
function clearBusy(ownCtx) {
    if (!ownCtx || ctx !== ownCtx) return;
    ctx.busy = false;
    applyBusyStateFor(ctx.busy);
}

/** S3-3：请求中禁用全部选项并显示「…」（接口幂等由后端负责，前端只防连点） */
function setBusy(busy) {
    if (ctx) ctx.busy = !!busy;
    applyBusyStateFor(!!busy);
}

function applyBusyStateFor(busy) {
    const overlayEl = document.getElementById(OVERLAY_ID);
    if (!overlayEl) return;
    // 解除忙态：换一层「干净的」重渲染（恢复选项文案与可点性）
    if (!busy) { render(); return; }
    overlayEl.querySelectorAll('.movement-dialog-opt').forEach(el => {
        el.disabled = true;
        el.textContent = '…';
    });
}

// ===== S4 · 结果与失败呈现 =====

/**
 * 结果态（同行成功后换成本卡片；玩家必须看得见"这一辰发生了什么"）
 * @param {Object} params
 * @param {string} params.title
 * @param {string} params.message
 * @param {Object|null} params.bead  invite/respond 返回的 bead
 * @param {string[]} params.participantNames 同行者**角色名**（用名非 ID）
 * @param {boolean} [params.deduped] ★S1：后端回 `deduped:true`（同 key 重投）⇒ 如实告知"同一段行程"
 */
export function showMovementResult({ title = '同行', message = '', bead = null, participantNames = [], deduped = false } = {}) {
    const lines = [];
    if (bead) {
        if (Array.isArray(participantNames) && participantNames.length) {
            lines.push(`同行：${participantNames.join('、')}`);
        } else if (Array.isArray(bead.participants) && bead.participants.length) {
            // 兜底：后端 participants 是 id 列表 ⇒ 转成名字再呈现（绝不裸 id）
            lines.push(`同行：${bead.participants.map(characterNameOf).filter(Boolean).join('、')}`);
        }
        if (bead.breathCount) lines.push(`${bead.breathCount} 息`);
        if (bead.isIncomplete) lines.push('此行未竟，日后可续');
        if (bead.entryId) lines.push(`此行记于 ${String(bead.entryId).slice(-8)}`);
        // ★S2（批三 MOVEMENT-TRUST）初息·纳象：**唯一判据 = 后端回包**
        //   ★不许前端自算数字（判例「数字必须与回包逐字一致」）：这里只做呈现 + 取摘要切片。
        const naxiang = describeNaxiang(bead);
        if (naxiang) lines.push(naxiang);
    }

    // ★S1：同一请求重投 ⇒ 明确告诉玩家"没有新珠"（不谎报）
    const head = deduped ? '这一段行程已记下（同一请求不会重复成珠）。' : message;

    // ★甲方案 A 面：先把回包里**已经带了**的段交给弹层；回包不带段（当前后端形状）时，
    //   再按 entryId 只读取回一次（见 hydrateSegmentsFromChronicle 的三层注释）。
    const segments = collectBeadSegments(bead);

    openMovementDialog({
        title,
        message: [head, ...lines].filter(Boolean).join('　'),
        // ★接线钉 J5：这里必须把 segments 真的交给弹层（消费方绑定，不是"函数写了没人调"）
        segments,
        options: [{ id: 'ok', label: '知道了', onSelect: () => closeMovementDialog() }]
    });

    if (!segments.length) hydrateSegmentsFromChronicle(bead);
}

/**
 * 从一颗珠子（回包 bead / 时间线条目 / 库内文档）里取各息叙事段（纯函数·不抛）
 *
 * 两种形状都收：
 *   ① `movementMeta.segments`（落库与时间线的权威形状，`MovementBeadEngine` 写入）
 *   ② 顶层 `segments`（若将来路由改为透传，前端不必再改一次）
 * ★拿不到就返回空数组 ⇒ 上层"不显示这一块"，绝不用别的字段拼一段像叙事的假文本。
 */
function collectBeadSegments(bead) {
    if (!bead || typeof bead !== 'object') return [];
    const fromMeta = bead.movementMeta && bead.movementMeta.segments;
    const raw = Array.isArray(fromMeta)
        ? fromMeta
        : (Array.isArray(bead.segments) ? bead.segments : []);
    return raw.filter(seg => seg && typeof seg === 'object');
}

/**
 * ★甲方案 A 面「补取」：回包不带 segments ⇒ 用 entryId 从**既有只读端点**取回那一颗珠。
 *
 * 【为什么需要】`routes/movement.js buildBeadPayload` 只挑
 *   `entryId/breathCount/isIncomplete/participants/纳象/凝缩`，`movementMeta.segments` 被投影掉。
 *   光把渲染接上，真机弹窗里永远是空块（这正是本批要治的"数据层有、体验层没有"）。
 *
 * 【为什么选这条】`GET /api/games/:gameId/chronicle/v2/beads?entryIds=` 是**既有**只读端点，
 *   `entryIds` 精确命中 ⇒ 不会像"按场景 + 时间窗猜"那样撞上同辰其它珠、显示错一段叙事。
 *   而且纯前端改动 ⇒ **不需要重启后端**（本批硬约束）。
 *
 * 【被放弃的】① 改 `buildBeadPayload` 加透传：要重启后端才有用，且会改动既有回包形状锚
 *   （`movement-respond-self-resolve` 的 S2d 是 `toEqual` 整包）⇒ 留给下一手，回执 §四 已记。
 *   ② 从 `state`/本地缓存里找：珠子的 segments 从不进前端 state，找了也是空。
 *
 * ★失败静默降级（只 warn）：这是附加信息，不许把"行程已成功"拖成"失败"。
 */
async function hydrateSegmentsFromChronicle(bead) {
    const entryId = bead && bead.entryId;
    if (!entryId || !state.gameId || !state.saveId) return;
    const ownCtx = ctx;                        // 记住是哪一层弹层：陈旧回包不许写到新弹层
    try {
        const res = await chronicleApi.beads(state.gameId, {
            saveId: state.saveId,
            entryIds: entryId,
            limit: 1
        });
        const list = (res && res.data && Array.isArray(res.data.beads)) ? res.data.beads : [];
        const hit = list.find(b => b && b.entryId === entryId) || list[0] || null;
        const segments = collectBeadSegments(hit);
        if (!segments.length) return;
        if (!ctx || ctx !== ownCtx) return;    // 弹层已关 / 已换层 ⇒ 不写陈旧数据
        ownCtx.segments = segments;
        render();
    } catch (error) {
        console.warn('[MovementDialog] 各息叙事补取失败（不影响行程结果）:', error && error.message);
    }
}

/**
 * 初息·纳象呈现文案（**全部取自后端回包**·前端零自算）
 *
 * 后端（`routes/movement.js buildBeadPayload/projectNaxiang`）回：
 *   `initialHexagram` · `resonance: [{summary,hexagram,score}]` · `resonanceCount`
 *
 * 三态：
 *   ① `resonanceCount > 0` ⇒ `初息·纳象：场域卦「X」· 纳共振 N 珠` + 前 1~2 条摘要
 *   ② `resonanceCount === 0` 且**回包确实带了该字段** ⇒ 「此辰无共振可取」（如实·不编 0/占位）
 *   ③ 回包**根本没有** naxiang 字段（旧后端/未接线）⇒ 返回 null（如实不显示）
 *
 * @returns {string|null}
 */
function describeNaxiang(bead) {
    const hasField = Object.prototype.hasOwnProperty.call(bead, 'resonanceCount')
        || Object.prototype.hasOwnProperty.call(bead, 'initialHexagram')
        || Object.prototype.hasOwnProperty.call(bead, 'resonance');
    if (!hasField) return null;                    // ③ 旧形态：如实不显示

    const hexagram = bead.initialHexagram || '';
    const list = Array.isArray(bead.resonance) ? bead.resonance.filter(Boolean) : [];
    // ★数字只读回包（`resonanceCount`），**不**用 `list.length` 自算
    const count = Number.isFinite(Number(bead.resonanceCount)) ? Number(bead.resonanceCount) : list.length;

    if (count <= 0) return '初息·纳象：此辰无共振可取';   // ② 如实说"无"

    const parts = [`初息·纳象：场域卦「${hexagram || '未明'}」`, `纳共振 ${count} 珠`];
    const briefs = list.slice(0, 2)
        .map(r => (r && r.summary ? String(r.summary) : ''))
        .filter(Boolean);
    if (briefs.length) parts.push(briefs.join('；'));
    return parts.join(' · ');
}

/** 失败态：红字可见（V4 ①~④ 逐类响亮·绝不吞成静默 console） */
export function showMovementError(message, { title = '未能成行', retry = null } = {}) {
    const options = [];
    if (typeof retry === 'function') {
        options.push({ id: 'retry', label: '再试一次', onSelect: () => { closeMovementDialog(); retry(); } });
    }
    options.push({ id: 'ok', label: '知道了', onSelect: () => closeMovementDialog() });
    openMovementDialog({ title, message: messageOf({ message }), tone: 'error', options });
}

// ===== S1 · 玩家主动：相邻场景 = 同行分岔点 =====

/**
 * 选项③ 自定义输入：独立一层弹层（输入框 + 「就说这句」提交按钮）
 * @param {Object} params
 * @param {string} params.onSend (text) => void  玩家原话**原样透传**（S6-2：本批不做语义解析）
 */
function openCustomTextDialog({ title, message = '', hint = '说点什么…', onSend }) {
    openMovementDialog({
        title,
        message,
        customEnabled: true,
        customHint: hint,
        options: [{
            id: 'custom-send',
            label: '就说这句',
            onSelect: () => {
                const input = document.querySelector(`#${OVERLAY_ID} .movement-dialog-input`);
                const text = input ? String(input.value || '').trim() : '';
                if (!text) { showMovementError('请先写下要说的话', { title: '还没说话' }); return; }
                if (typeof onSend === 'function') onSend(text);
            }
        }]
    });
    const input = document.querySelector(`#${OVERLAY_ID} .movement-dialog-input`);
    if (input && typeof input.focus === 'function') input.focus();
}

/**
 * 相邻场景点击入口（panels.js 调用）
 * @param {Object} params
 * @param {string} params.targetSceneId 目标场景 id
 * @param {string} [params.targetSceneName] 目标场景名（标题用名）
 */
export function openMovementInviteDialog({ targetSceneId, targetSceneName, preferInteractive = false } = {}) {
    if (!targetSceneId) return;
    openMovementDialog(buildInviteCtx(targetSceneId, targetSceneName, preferInteractive));
}

function buildInviteCtx(targetSceneId, targetSceneName, preferInteractive = false) {
    const candidates = presentCharacters();
    const sceneLabel = targetSceneName || String(targetSceneId).split('/').pop();
    const options = [];

    if (candidates.length === 1) {
        const only = candidates[0];
        options.push({
            id: 'invite',
            label: `邀${only.name}同行`,
            onSelect: () => runInvite({ targetSceneId, characterId: only.id, characterName: only.name, preferInteractive })
        });
    } else if (candidates.length > 1) {
        // 多人 ⇒ 先选同行者（多选项），再驱动接口
        options.push({
            id: 'pick',
            label: '邀请同行的在场角色',
            hint: candidates.map(c => c.name).join('、'),
            onSelect: () => {
                openMovementDialog({
                    title: `与谁同行去「${sceneLabel}」`,
                    message: '选一位同行的伙伴',
                    options: candidates.map(c => ({
                        id: c.id,
                        label: c.name,
                        onSelect: () => runInvite({ targetSceneId, characterId: c.id, characterName: c.name, preferInteractive })
                    }))
                });
            }
        });
    }

    // ② 独自前往：走**既有** moveToScene（一字不改其行为）
    options.push({
        id: 'alone',
        label: '独自前往',
        hint: '不邀请任何人',
        onSelect: async () => {
            closeMovementDialog();
            const { moveToScene } = await import('./panels.js?v=84');
            await moveToScene(targetSceneId);
        }
    });

    // ③ 自定义输入（customText 原样透传给 invite；玩家原话不做语义解析——S6-2 登记项）
    options.push({
        id: 'custom',
        label: '自定义输入…',
        hint: '把你的话原样说给他听',
        onSelect: () => {
            const target = candidates[0] || null;
            openCustomTextDialog({
                title: `去「${sceneLabel}」`,
                message: target ? `对${target.name}说点什么，再问一次同行` : '写下你的话（此地无人可邀，可改为独自前往）',
                hint: target ? `对${target.name}说点什么…` : '说点什么…',
                onSend: (text) => runInvite({
                    targetSceneId,
                    characterId: target ? target.id : '',
                    characterName: target ? target.name : '',
                    customText: text,
                    preferInteractive
                })
            });
        }
    });

    return {
        title: `去「${sceneLabel}」`,
        message: candidates.length
            ? '要不要邀在场的人一起走？'
            : '此刻此间无人可邀，只能独自前往',
        options
    };
}

/**
 * 驱动 POST /api/movement/invite（唯一 invite 调用点·V1 正面锚）
 * @param {string} [requestId] ★S1：**同一用户动作的重试必须沿用同一个 id**
 *   （首次调用缺省 ⇒ 现场生成；"再试一次"重试 ⇒ 把首次的 id 带回来）
 * @param {boolean} [preferInteractive] ★TD-20261019-MOVEFLOW-NARRATIVE 乙-3：
 *   true ⇒ 先试交互通道（`POST /api/movement/open`）；凝缩态/失败**继续往下**走既有 `/invite`。
 *   ★为什么这个开关在这里而不是在 panels.js 里直接调 `/open`：
 *     选人、独自前往、自定义输入三条岔口都汇合在本函数 ⇒ 只有这里能"优先一次"而不复制选择器
 *     （雷 2026-10-19 定音：「CSS/实现可以学习沿用现有的，尽量不要重复造轮子」）。
 *     放弃的方案：把 `/open` 写进 panels 的点击处理 —— 那要在面板里再写一份"邀谁/多人选谁"，
 *     或丢掉"独自前往/自定义输入"两个既有出口（无人可邀时它们仍是唯一出路）。
 */
async function runInvite({ targetSceneId, characterId, characterName, customText, requestId, preferInteractive = false }) {
    if (!state.saveId) { showMovementError('尚未选择存档'); return; }
    if (!characterId) { showMovementError('此地无人可邀，请选择「独自前往」', { title: '无人同行' }); return; }
    const ownCtx = ctx;
    // ★S1：一个用户动作 = 一个 clientRequestId；重试沿用（后端据此只落一颗珠）
    const clientRequestId = requestId || newClientRequestId();

    // ★★乙-3：优先进交互通道（一息一请求 + 玩家可插话）
    //   做了什么：同一个 `clientRequestId` 先打 `/open`；返回 false（凝缩态/旧后端/失败）⇒ 不 return，继续走 /invite。
    //   为什么沿用同一个 id：`/open` 可能"写成功后响应丢了"⇒ 回落 `/invite` 时同键重投，
    //     后端 sparse unique 下只取回那颗珠（`deduped:true`），不会落第二颗。
    //   为什么失败**不弹错**：失败已由下面 `/invite` 自己的响亮呈现兜住；这里只留一条 console 线索
    //     （两层各弹一次 = 玩家看到两个"失败"，且第二个还是同一个理由）。
    if (preferInteractive) {
        setBusy(true);
        try {
            const layer = await import('./movement-layer.js?v=84');
            const handled = await layer.openInteractiveMovement({
                targetSceneId,
                characterName,
                characterId,
                customText,
                requestId: clientRequestId
            });
            if (handled) return;
        } catch (error) {
            console.warn('[MovementDialog] 交互通道不可用，回落旧通道 /invite:', error && error.message);
        }
    }

    setBusy(true);
    try {
        const res = await movementApi.invite({
            saveId: state.saveId,
            characterId,
            destination: targetSceneId,
            ...(customText ? { customText } : {}),
            clientRequestId
        });
        if (res && res.success === false) {
            showMovementError(res.message || '邀请失败', { retry: () => runInvite({ targetSceneId, characterId, characterName, customText, requestId: clientRequestId }) });
            return;
        }
        const data = (res && res.data) || {};
        handleInviteDecision(data, { characterId, characterName, targetSceneId });
    } catch (error) {
        // V4：400（目的地=当前/参数缺失）· 404（存档/角色不存在）· 401（未登录）· 500 ⇒ 显示后端 message
        showMovementError(messageOf(error));
    } finally {
        clearBusy(ownCtx);
    }
}

/**
 * 处理 invite 的三判定（agree / refuse|counter / custom_continue）
 * ★`characterId` 必须**随参数带进来**：counter 的 accept_counter 分支要以改道目的地**重新 invite**，
 *   而那次调用需要同一个同行者 id。首版只在 `runInvite` 的形参里有它，`handleInviteDecision` 的作用域
 *   里没有 ⇒ 点击 accept_counter 抛 `ReferenceError: characterId is not defined`
 *   ⇒ 按钮**看起来活着、实际仍是死键**（真机 + V9 元锚同时抓到）。
 */
function handleInviteDecision(data, { characterId, characterName, targetSceneId }) {
    const decision = data && data.decision;
    if (decision === 'agree') {
        // ★不在 invite 成功后**再**调 saveApi.move（后端 :83 已迁位置 ⇒ 双写会造两次位置变更）
        const names = [characterName].filter(Boolean);
        if (Array.isArray(data.bead?.participants)) {
            const mapped = data.bead.participants.map(characterNameOf).filter(Boolean);
            if (mapped.length) names.splice(0, names.length, ...mapped);
        }
        setState({ currentSceneId: targetSceneId });
        refreshAfterExternalMove();
        showMovementResult({
            title: `与${characterName || '同伴'}同行`,
            message: data.response || '你们一同上路。',
            bead: data.bead || null,
            participantNames: names,
            // ★S1：同 key 重投 ⇒ 后端回 deduped:true ⇒ 如实告知（不谎报新珠）
            deduped: !!data.deduped
        });
        return;
    }
    if (decision === 'custom_continue') {
        // NPC 让你把话说完 ⇒ 回到本场景的分岔对话框（原话不丢：先呈现后端回执）
        openMovementDialog({
            title: '话还没说完',
            message: data.response || '',
            options: [{
                id: 'back',
                label: '再说一次',
                onSelect: () => { closeMovementDialog(); openMovementInviteDialog({ targetSceneId }); }
            }]
        });
        return;
    }

    // refuse / ask（反问）⇒ 呈现 response 文案 + options
    // ★N1（TD-20260915-MOVEMENT-UI §六·P1 死选项）：
    //   后端产出的真 option id 全集 = { ack, accept_counter, decline, setout, custom }
    //   （playerMovementBeadService.js:91/106/107/122/136）。逐类给出**真消费者**：
    //     ① 带 redirectSceneId（accept_counter）⇒ 以改道目的地**重新 invite**（唯一能拿到 agree 的路径）
    //     ② ack / decline / think / ok 等确认项 ⇒ **关闭弹层**（S1-2②「含"我再想想"=关闭」）
    //     ③ custom ⇒ 展开自定义输入
    //     ④ 未知 id ⇒ withConsumers 兜底补「点击即关闭」⇒ 结构上不可能再有死按钮
    // ★N3（前端侧）：redirectSceneId === 玩家当前场景 的选项**不渲染**——后端 `/invite:87` 对
    //   `destination === fromScene` 直接 400，渲染它等于给玩家一个必然失败的按钮。
    //   （★另注：后端规则② 亦已在雷定音 A 案中修正 ⇒ "她本就要来此处"不再反问，见 N3-后端）
    const here = currentSceneId();
    const rawOptions = Array.isArray(data.options) ? data.options : [];
    const options = rawOptions
        .filter(opt => {
            const redirect = opt && opt.redirectSceneId;
            if (!redirect) return true;
            if (here && redirect === here) {
                console.info('[MovementDialog] 改道目的地=玩家当前场景 ⇒ 不渲染该选项（后端必 400）:', redirect);
                return false;
            }
            return true;
        })
        .map(opt => {
            const id = (opt && opt.id) || 'opt';
            const label = (opt && opt.label) || '';
            const redirect = opt && opt.redirectSceneId;

            // ① 改道同行：以 redirectSceneId 重新驱动 invite（消费方绑定·真后端唯一 agree 路径）
            //    ★characterId/characterName 取自本函数的参数（**不是**未定义的裸变量——
            //      首版把 `characterId` 当全局用，真机抛 ReferenceError ⇒ 按钮又成死键）
            if (redirect) {
                return {
                    id,
                    label: label || '那我先陪你去',
                    onSelect: () => runInvite({ targetSceneId: redirect, characterId, characterName })
                };
            }
            // ③ 自定义输入
            if (id === 'custom' || (opt && opt.custom)) {
                return {
                    id: 'custom',
                    label: label || '自定义输入…',
                    onSelect: () => openCustomTextDialog({
                        title: `${characterName || '他'}的回答`,
                        message: data.response || '',
                        hint: characterName ? `对${characterName}说…` : '说点什么…',
                        onSend: (text) => runInvite({ targetSceneId, characterId, characterName, customText: text })
                    })
                };
            }
            // ② 确认/婉拒项（后端 ack / decline / setout，以及其它一切"只是回应"的选项）⇒ 关闭弹层
            return {
                id,
                label: label || '好',
                onSelect: () => closeMovementDialog()
            };
        });
    // 前端自推的「我再想想」= 关闭（S1-2② 明文）
    options.push({ id: 'think', label: '我再想想', onSelect: () => closeMovementDialog() });
    openMovementDialog({
        title: `${characterName || '他'}的回答`,
        message: data.response || '',
        options
    });
}

// ===== S2 · NPC 主动：封珠后带去向意向 =====

/**
 * 封珠后弹对话框（dialogue-service.closeCurrentDialogue 调用）
 * ★V-18：**空场景邀约（`sceneId === null`）=「跟着走」**也要弹（V-14 件5/6a 定音）；
 *   函数内按 `sceneId` 自判，**不新增 `variant` 形参**（那样 `reopen()` 会丢，INV §三-5）。
 * @param {Object} params
 * @param {Object} params.pendingDestination 去向意向（`sceneId === null` ⇒ 空场景）
 * @returns {boolean} 是否真的弹了对话框
 */
export function openMovementRespondDialog({ pendingDestination } = {}) {
    if (!pendingDestination) return false;
    const toScene = pendingDestination.sceneId;
    // ★★V-18（INV §三-2 / 令 §九-C · V18-11）：**第二张早退门**。
    //   原来那行是「无 toScene 即直接 return false」⇒ 只拆 dialogue-service 第一张门等于没改
    //   （调用进来仍被这里挡，且不开弹层也不打针 = 静默）。
    //   空场景（`sceneId === null`）放行；缺键/空串仍按旧判据早退（AI 提取路径不弹）。
    const isFollowMe = pendingDestination.sceneId === null;
    if (!toScene && !isFollowMe) return false;
    // ★S2 甲（2026-10-26）：**不再显示 summary**（正则抽取残片，不可信）；也不再拼成"她的话"。
    //   只报"似要离开 + 前往地名"；呈现一律用名非 ID（V7），地名缺省「别处」。
    //   ★V-18：空场景**没有目的地** ⇒ 不许编「别处」（P1-6 假话），文案另起一句。
    const sceneDisplay = pendingDestination.sceneName || '别处';

    // 同行者：**意向归属优先**（A-21：pendingDestination.characterId）。
    //   ★多 NPC 同场时不能拿 participants/currentParticipants 的第一个猜——那是另一套顺序，
    //     会造成「UI 写林婉、移动珠/发言却是银蕊」。无归属的旧数据才回落第一人。
    const ownerId = pendingDestination && pendingDestination.characterId;
    const npcId = ownerId || (state.currentParticipants || []).find(p => p && p !== state.userId) || '';
    const npcName = characterNameOf(npcId) || '同行者';

    // ★V18-3：空场景文案 =「她要带你走」——**不含具体地名**（没有目的地可报）。
    const dialogTitle = isFollowMe ? `${npcName}示意你跟上` : `${npcName}要走了`;
    const dialogMessage = isFollowMe ? '她要带你走——跟上她？' : `${npcName}似要离开（前往${sceneDisplay}）`;

    const runRespond = (choice, customText) => runRespondChoice({
        choice, customText,
        toScene,
        toSceneName: pendingDestination.sceneName || '',
        npcId,
        npcName
    });

    // ★C-1（雷 2026-10-22 定音）：关闭弹层不静默悬置，也不直接让她走——
    //   先弹一次“留下/继续想想”的确认；只有确认“留下”才走 stay 收口。
    //   ★answered：选项已选/已走 API 后，结果弹层再关闭时不得二次确认。
    let answered = false;
    let suppressReopen = false;
    const choose = (choice, customText) => {
        answered = true;
        return runRespond(choice, customText);
    };
    const reopen = () => {
        suppressReopen = true;
        try { return openMovementRespondDialog({ pendingDestination }); }
        finally { suppressReopen = false; }
    };
    const confirmDismiss = () => {
        if (answered) return;
        openMovementDialog({
            title: '要留下吗？',
            // ★V-18（INV §三-4）：空场景 stay 走件6c —— `toScene == null` 时**不造位移、她也不走**
            //   ⇒ 原来的「她会先走」是承诺不兑现的假话；这里按是否空场景分叉。
            message: isFollowMe
                ? `关闭会视为「留下」，${npcName}仍在此处。`
                : `关闭会视为「留下」，${npcName}会先走。`,
            footText: '点背景或按 Esc 返回幕间',
            onClose: () => { if (!answered && !suppressReopen) reopen(); },
            options: [
                { id: 'stay', label: isFollowMe ? '留下' : '留下，让她先走', onSelect: () => { answered = true; runRespond('stay'); } },
                { id: 'back', label: '继续想想', onSelect: reopen }
            ]
        });
    };

    openMovementDialog({
        title: dialogTitle,
        message: dialogMessage,
        footText: '点背景或按 Esc：会先确认是否留下',
        onClose: confirmDismiss,
        options: [
            { id: 'follow', label: '我跟你一起去', onSelect: () => choose('follow') },
            { id: 'stay', label: '你去吧，我留在这里', onSelect: () => choose('stay') },
            {
                id: 'custom',
                label: '自定义输入…',
                hint: '继续把话说完（不封珠、不移动）',
                onSelect: () => {
                    answered = true;
                    openCustomTextDialog({
                        title: dialogTitle,
                        message: dialogMessage,
                        hint: `对${npcName}说…`,
                        onSend: (text) => runRespond('custom', text)
                    });
                }
            }
        ]
    });
    return true;
}

/**
 * ★★V-14 P5 W-5/W-6（令 `TD-20261213-V14-P5` §三）→ **V-25 W-1/W-2（TD-20261214-V25-INVITEFIX）**：
 *   **「邀她同行」独立入口卡** —— 从「结束对话」的交接卡**拆出来**，只由独立按钮触发。
 *
 * ── 为什么还在 `/close` **之前**（不是"封珠之后"）────────────────────────────
 *   定音 D2/D3：邀约只落**交接点**（封珠），双向**同一幕间、同一 `/respond`**，只 `initiator` 不同。
 *   W-6 写死「`/close` 请求体带上 `playerInvite`」⇒ 玩家意向必须随**那一次**封珠请求入体；
 *   而幕间正是由那一次封珠建立 ⇒ **封珠完成之后再邀没有载体**（再打 `/close` 会走
 *   `already_closed` 幂等短路，不建幕间——见 `dialogueBeadService.closeDialogue` 的并发短路）。
 *   ⇒ 本卡时点 = 点「**邀她同行**」之后、发 `/close` 之前（W-1：结束对话不再走本卡）。
 *
 * ── 边界（逐条对齐令 §一 W-1/W-2 + §六）──────────────────────────────────────
 *   · **W-1 拆两入口**：「结束对话」直接 `/close`（不弹本卡）；「邀她同行」独立按钮选目的地，
 *     带 `playerInvite` 触发同一 `/close`（同一轮收束+判定）。
 *   · **W-2 她已在邀你**（`hasHerInvitePending`）⇒ 独立按钮隐藏；本函数只被独立入口调用。
 *   · 目的地 = 当前场景**可及列表**（复用既有取数 `sceneApi.adjacentPlaces`，P2-β-1 同一投影）
 *     + **「就在这儿」**（同场，`sceneId=当前场景`，后端按 W-4 归一成 `toScene:null`）
 *     + **「写个地名…」**（地名 → 后端 S2 反查；未命中 ⇒ 400 + 针）。
 *   · 取消（Esc / 点背景 / ✕）= **不封珠**（弹出对话框 ≠ 强制选择）；玩家可再点入口。
 *   · ★不再提供「直接结束对话」选项（W-1：结束走独立按钮；本卡只负责"邀她同行"这一件事）。
 *
 * @param {Object} p
 * @param {Array<{id:string,name:string}>} p.characters 本场可邀角色（调用方用 `presentCharacters()` 取）
 * @param {(invite:{characterId:string, sceneId:string|null, toSceneName?:string}|null) => void} p.onSeal
 *        确认：带意向 = 邀她同行（`settle` 防御性保留 null 形参，但 UI 不再产出「直接结束」）
 * @param {Function} [p.onCancel] 取消（不封珠）
 * @returns {boolean} 是否真的弹了卡
 */
export function openPlayerInviteDialog({ characters = [], onSeal, onCancel } = {}) {
    const list = (Array.isArray(characters) ? characters : []).filter(c => c && c.id);
    if (!list.length || typeof onSeal !== 'function') return false;
    let settled = false;
    // 换层（首卡 → 选目的地）时 `openMovementDialog` 会先关旧层并触发旧层的 onClose
    //   ⇒ 用 `navigating` 区分"换层"与"玩家取消"（否则换层会被当成取消）。
    let navigating = false;
    const go = (fn) => { navigating = true; try { fn(); } finally { navigating = false; } };
    // ★异步换层（取可及列表期间旧层还开着）：`navigating` 必须**跨 await 保持**
    //   —— 否则新层 `openMovementDialog` 关旧层时旧层 onClose 会把"换层"当成"取消"。
    const goAsync = (fn) => {
        navigating = true;
        return Promise.resolve()
            .then(fn)
            .catch((e) => { console.warn('[MovementDialog] 换层失败:', e && e.message); })
            .then(() => { navigating = false; });
    };
    const settle = (invite) => {
        if (settled) return;
        settled = true;
        closeMovementDialog();
        try { onSeal(invite || null); } catch (e) { console.warn('[MovementDialog] 邀她同行回调失败:', e && e.message); }
    };
    const abort = () => {
        if (settled || navigating) return;
        settled = true;
        if (typeof onCancel === 'function') { try { onCancel(); } catch (_) { /* 静默 */ } }
    };
    /** 可及列表（失败 ⇒ 只给「就在这儿 / 写个地名」，不静默假装没有别处） */
    const reachItems = async () => {
        const here = currentSceneId();
        if (!here || !state.gameId) return [];
        try {
            const res = await sceneApi.adjacentPlaces(here, { gameId: state.gameId, limit: 12 });
            const proj = (res && res.data) || res || null;
            return (proj && Array.isArray(proj.items)) ? proj.items : [];
        } catch (e) {
            console.warn('[MovementDialog] 可及列表取数失败（只给同场/写地名）:', e && e.message);
            return [];
        }
    };
    const destCard = (char, items) => {
        const options = [];
        const near = (Array.isArray(items) ? items : []).slice(0, 12);
        near.forEach((it, i) => {
            const sid = it && (it.sceneId || it.id);
            if (!sid) return;
            const sname = (it && (it.sceneName || it.name)) || String(sid).split('/').pop();
            options.push({ id: `dest-${i}`, label: `去「${sname}」`, onSelect: () => settle({ characterId: char.id, sceneId: String(sid) }) });
        });
        // ★同场选项 = 「就在这儿」（W-5）：`sceneId=当前场景` ⇒ 后端 W-4 归一为 `toScene:null`
        options.push({
            id: 'here',
            label: '就在这儿',
            hint: '不用去别处',
            onSelect: () => settle({ characterId: char.id, sceneId: currentSceneId() || null })
        });
        options.push({
            id: 'name',
            label: '写个地名…',
            hint: '地名原话交给程序反查',
            onSelect: () => go(() => openCustomTextDialog({
                title: `邀${char.name}同行去…`,
                message: '写下要去的地方（照她的叫法写，程序按地名反查）',
                hint: '比如「行辕」',
                onSend: (text) => settle({ characterId: char.id, sceneId: null, toSceneName: text })
            }))
        });
        // ★V-25 W-1：不再有「直接结束对话」选项——结束走独立按钮直接 `/close`；本卡只做"邀她同行"。
        openMovementDialog({
            title: `邀${char.name}同行`,
            message: '选一个去处：封珠后她会与你同行。',
            footText: '点背景或按 Esc：先不封珠',
            onClose: abort,
            options
        });
    };
    const openDest = async (char) => {
        const items = await reachItems();
        if (settled) return;                    // 取数期间已被取消
        destCard(char, items);
    };
    if (list.length > 1) {
        openMovementDialog({
            title: '邀谁同行',
            message: '选一位同行的伙伴',
            footText: '点背景或按 Esc：先不封珠',
            onClose: abort,
            options: [
                ...list.map((c, i) => ({
                    id: `char-${i}`,
                    label: `邀${c.name}同行`,
                    onSelect: () => { goAsync(() => openDest(c)); }
                }))
                // ★V-25 W-1：不再提供「直接结束对话」选项（结束走独立按钮，本卡只负责邀约）。
            ]
        });
    } else {
        // 单位角色：直接进目的地选择（少一层点击；取消路径同样走 abort）
        goAsync(() => openDest(list[0]));
    }
    return true;
}

/**
 * ★★V-14 P5 W-6（令 `TD-20261213-V14-P5` §三）：**玩家邀约的当场兑现**。
 *
 * 用在：`dialogue-service.closeCurrentDialogue` 封珠收口之后（回包 `pendingDestination.initiator==='player'`）。
 * 为什么是"自动 follow"而不是再弹一张卡：玩家已在封珠交接卡上做过"邀谁 / 去哪"的决定
 *   （D2 邀约只落交接点 · D3 同一幕间同一 `/respond`）；再问一次 = 同一份意向两次确认。
 * ★复用**唯一** respond 调用点 `runRespondChoice`（V1 锚：`movementApi.respond` 只在本文件出现一次）。
 *
 * @param {{toScene?: string|null, npcId?: string}} p
 * @returns {Promise<void>}
 */
export function followPlayerInvite({ toScene = null, npcId = '' } = {}) {
    const id = npcId || '';
    return runRespondChoice({
        choice: 'follow',
        toScene: toScene || null,
        toSceneName: '',
        npcId: id,
        npcName: characterNameOf(id) || ''
    });
}

/**
 * ★V-18-R2（令 §十一 · P3 R-2）：`/respond` 的两类 409 由后端 **additive `code`** 区分：
 *   · `INTERLUDE_EXPIRED` = 过期 / 无幕间；
 *   · `NO_PENDING_DESTINATION` = 有珠但无去向。
 *   ★无 `code` 的 409（旧后端 / 第三类 409）⇒ 回落旧行为：响亮显示后端 message
 *     （不静默，也不冒充「她走了」）。
 */
function isExpiredRespondError(error) {
    return !!error && error.status === 409 && error.code === 'INTERLUDE_EXPIRED';
}

/** ★V-18-R2：无去向 ≠ 过期 —— 两文案不混（V18-14）。 */
function isNoDestinationRespondError(error) {
    return !!error && error.status === 409 && error.code === 'NO_PENDING_DESTINATION';
}

/**
 * ★★V-14 P5-8（补正 · lead 2026-12-13 19:5x 裁）：**玩家"就在这儿"邀她，而她已不在本场**。
 *   后端拒绝码 `COMPANION_LEFT`（409）：目的地不成立（不把她所在地顶替"这儿"、不产珠、不迁位）。
 *   文案与「她已经先走了」（过期）分开——那是"她按计划先走了"，这是"她根本不在这儿"。
 */
function isCompanionLeftError(error) {
    return !!error && error.status === 409 && error.code === 'COMPANION_LEFT';
}

/** 玩家同场邀约落空收口：同样**先关层再响亮告知**；info 针供真机归因。 */
function presentCompanionLeft() {
    closeMovementDialog();
    console.info('[MovementDialog] 同行失效（code=COMPANION_LEFT）：呈现=她已经不在这里了（已关层）');
    showMovementError('她已经不在这里了', { title: '没见到人' });
}

/** 过期收口：**先关层再响亮告知**（不许静默把按钮留在屏上）；info 针供 P4 归因。 */
function presentExpiredRespond() {
    closeMovementDialog();
    console.info('[MovementDialog] 同行失效（code=INTERLUDE_EXPIRED）：呈现=她已经先走了（已关层）');
    showMovementError('她已经先走了', { title: '没赶上' });
}

/** 无去向收口：同样先关层；文案与「过期」分开（V18-14：两文案不混）。 */
function presentNoDestinationRespond() {
    closeMovementDialog();
    console.info('[MovementDialog] 同行失效（code=NO_PENDING_DESTINATION）：呈现=没有可跟的去向（已关层）');
    showMovementError('你们没有说好要去哪里，这一程跟不了', { title: '没有去向' });
}

/**
 * 驱动 POST /api/movement/respond（唯一 respond 调用点·V1 正面锚）
 * @param {string} [requestId] ★S1：同一用户动作的重试沿用同一个 id（后端只落一颗珠）
 */
async function runRespondChoice({ choice, customText, toScene, toSceneName = '', npcId = '', npcName = '', requestId }) {
    if (!state.saveId) { showMovementError('尚未选择存档'); return; }
    const ownCtx = ctx;
    const clientRequestId = requestId || newClientRequestId();
    setBusy(true);
    try {
        // ★不传对话珠标识：由后端自解析（S2-3 非全知）
        // ★S1：带 clientRequestId（同动作重试沿用 ⇒ 幂等）
        const res = await movementApi.respond({
            saveId: state.saveId,
            choice,
            ...(customText ? { customText } : {}),
            clientRequestId,
            // ★T-14：follow 尝试走**交互态**（复用 /open 的同一服务/同一移动层）；旧后端不认识该键 ⇒ 回旧形状
            ...(choice === 'follow' ? { interactive: true } : {})
        });
        if (res && res.success === false) {
            showMovementError(res.message || '回应失败', {
                retry: () => runRespondChoice({ choice, customText, toScene, requestId: clientRequestId })
            });
            return;
        }
        const data = (res && res.data) || {};
        // ★V-18（INV §三-7 / P1-4）：前端手里的 `toScene` 在空场景邀约下是 **null**（没有目的地），
        //   而**真目的地**在后端回的珠上（`bead.movementMeta.endScene`）⇒ 刷新/进层一律用它兜底；
        //   否则抵达后 `panels.refreshAfterExternalMove` 收到空串会**回落旧场景**。
        const effectiveToScene = (data.bead && data.bead.movementMeta && data.bead.movementMeta.endScene) || toScene;

        if (data.decision === 'custom_continue') {
            // 不封珠、不移动：玩家继续把话说完
            openMovementDialog({
                title: '话还没说完',
                message: data.response || '',
                options: [{ id: 'ok', label: '知道了', onSelect: () => closeMovementDialog() }]
            });
            return;
        }

        if (data.decision === 'stayed') {
            // ★V-29（2026-12-17 真机）：幕间 stay 不是"只改选择"。
            // 后端的 resolveCompanionInterlude 会 expandOffstageMovement + updatePositions
            // 让她离场（回该分支时已有 A 位置；日志「离场=chnv2_…」）。
            // 旧前端只弹「你留了下来」就 return ⇒ 舞台还按旧 save/旧在场留着她，直到 F5。
            // 她可以离开，但画面必须跟后端同一份新态：与 followed/meet_there 同用这一刷新入口。
            if (data.interlude && data.interlude.resolved === true) {
                refreshAfterExternalMove();
            }
            openMovementDialog({
                title: '你留了下来',
                message: data.response || '你留在原地，目送他远去。',
                options: [{ id: 'ok', label: '知道了', onSelect: () => closeMovementDialog() }]
            });
            return;
        }

        if (data.decision === 'followed') {
            // ★2-2B meet_there：她已先到 ⇒ 玩家独行；不弹“一同上路”，不产同行珠/CG。
            if (data.meetThere) {
                setState({ currentSceneId: toScene });
                refreshAfterExternalMove();
                openMovementDialog({
                    title: '她已先到',
                    message: `你独自到了${toSceneName || '目的地'}；${npcName}已先到，在那边等你。`,
                    options: [{ id: 'ok', label: '知道了', onSelect: () => closeMovementDialog() }]
                });
                return;
            }
            // ★A-25a：凝缩态同行成功但不建独立珠 ⇒ 明确“一息即到”，不假装进移动层，
            //   也不落到下面的“没有移动珠”错误分支。
            if (data.bead && data.bead.condensed === true) {
                setState({ currentSceneId: effectiveToScene });
                refreshAfterExternalMove();
                openMovementDialog({
                    title: '一息即到',
                    message: `一息之间，你们已到${toSceneName || '目的地'}。这一程为同卦凝缩，没有独立移动珠；位置已经更新。`,
                    options: [{ id: 'ok', label: '知道了', onSelect: () => closeMovementDialog() }]
                });
                return;
            }
            // ★★T-14 / RESPOND-UNIFY（雷定音「直接沿用玩家邀请」）：后端已按 `/open` 落**开放珠**并回
            //   `interactive` 形状 ⇒ 直接进**现有移动层**逐拍走，不再弹旧「一同上路」结果框。
            //   ★优先于旧分支：`interactive` 存在 = 这一程已按交互态落珠；再走 `showMovementResult`
            //   会让玩家以为"一次生成已完成"（且不会去 /advance 续行）。
            if (data.interactive && data.interactive.entryId) {
                closeMovementDialog();
                const entered = await enterInteractiveMovementFromRespond({
                    interactive: data.interactive,
                    characterId: npcId,
                    companionName: npcName,
                    // ★V-18（INV §三-7）：空场景跟随的真目的地只在珠上 ⇒ 用 endScene 兜（否则进层 toSceneId 为空）
                    toSceneId: effectiveToScene,
                    toSceneName
                });
                if (!entered) {
                    // ★进入失败不回落旧框、更不重发 /respond（会叠珠）：明确告知并收手。
                    showMovementError('这一程已经接上，但移动层没能打开。可在「行程回看」里续行。', { title: '移动层进入失败' });
                }
                return;
            }
            if (data.bead) {
                const names = Array.isArray(data.bead.participants)
                    ? data.bead.participants.map(characterNameOf).filter(Boolean)
                    : [];
                // ★S1：幂等命中（deduped）⇒ 位置/珠都已在，**不重复刷新**（避免再拉一次场景）
                if (!data.deduped) {
                    setState({ currentSceneId: effectiveToScene });
                    refreshAfterExternalMove();
                }
                showMovementResult({
                    title: '一同上路',
                    message: data.response || '你与他一同上路。',
                    bead: data.bead,
                    participantNames: names,
                    // ★S1：deduped 由 showMovementResult 统一改写为"已记下"文案
                    deduped: !!data.deduped
                });
            } else if (data.sameScene === true || (data.interlude && data.interlude.resolved === true)) {
                // ★★V-18-12（INV §三-6 / 令 §九-C）：`followed + bead:null` **不一定是失败**——
                //   空场景同场（她本就在此）后端已 resolved，不发移动珠、不迁位、不动场景
                //   ⇒ 这是**成功**（P2-5：同一形状曾表示两种相反事实，可辨位由后端 additive 给，前端不猜）。
                openMovementDialog({
                    title: '与她同行',
                    message: data.response || '你与她同行。',
                    options: [{ id: 'ok', label: '知道了', onSelect: () => closeMovementDialog() }]
                });
            } else {
                // 后端守卫 fromScene === toScene ⇒ 不产珠（合理负例）：响亮说明未成行
                showMovementError('你们并未动身（去向与当前所在相同）', { title: '没有成行' });
            }
            return;
        }

        openMovementDialog({
            title: '回应已送达',
            message: data.response || '',
            options: [{ id: 'ok', label: '知道了', onSelect: () => closeMovementDialog() }]
        });
    } catch (error) {
        // ★V-18-R2：两类 409 各按 code 分支（两文案不混）；无 code ⇒ 旧行为：显示后端 message
        if (isExpiredRespondError(error)) { presentExpiredRespond(); return; }
        if (isNoDestinationRespondError(error)) { presentNoDestinationRespond(); return; }
        // ★V-14 P5-8：玩家"就在这儿"邀她、她已不在本场 ⇒ 独立文案（与"她已经先走了"不混）
        if (isCompanionLeftError(error)) { presentCompanionLeft(); return; }
        // V4：409（无 code/其它 code）· 400（choice 非法）· 401 · 404 · 500 ⇒ 显示后端 message
        showMovementError(messageOf(error));
    } finally {
        clearBusy(ownCtx);
    }
}

/**
 * ★T-14：把 `/respond` 的交互回包送进**现有移动层**（动态 import；不在本文件复制一套移动 UI）。
 * @returns {Promise<boolean>} true = 已进入；false = 层模块/入口不可用或进入失败
 */
async function enterInteractiveMovementFromRespond({ interactive, characterId, companionName, toSceneId, toSceneName }) {
    try {
        const mod = await import('./movement-layer.js?v=84');
        if (!mod || typeof mod.enterMovementModeFromPayload !== 'function') {
            console.warn('[MovementDialog] movement-layer 缺少 enterMovementModeFromPayload');
            return false;
        }
        return await mod.enterMovementModeFromPayload({
            interactive,
            characterId: characterId || '',
            companionName: companionName || '',
            toSceneId: toSceneId || '',
            toSceneName: toSceneName || ''
        });
    } catch (error) {
        console.warn('[MovementDialog] 进入移动层失败:', error && (error.code || error.message));
        return false;
    }
}

/** 位置已由后端迁移 ⇒ 刷新面板/舞台/地图（不重复调 save 写接口） */
function refreshAfterExternalMove() {
    import('./panels.js?v=84')
        .then(m => m.refreshAfterExternalMove())
        .catch(e => console.warn('[MovementDialog] 位置刷新失败（静默）:', e.message));
}
