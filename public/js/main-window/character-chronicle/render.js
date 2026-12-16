/**
 * 角色志 · 纯渲染层（character-chronicle/render.js）
 *
 * 职责：把角色志所需的 HTML 片段渲染成字符串（无 DOM、无副作用、无网络）。
 * 来源：Y-P3-★2A / Y-E3 时期在 panels.js 内的角色面板渲染函数**迁入**本模块
 *      （MASTER-20260915-CHARCHRONICLE 批一）——逻辑一字未改，仅换载体。
 *
 * 架构约定：
 *   - 本模块是**叶子**：只 import 无、也不得反向 import panels.js（会成环）。
 *     panels.js 单向 import 本模块（它仍需要 renderYaoLines / renderHoutianSummary 画快照）。
 *   - escapeHtml 自带一份（本仓前端既有惯例：全前端 18 处本地副本，未做共享 util）。
 *   - 纯函数区用 ==CHARCHRON_PURE_BEGIN/END== 标记，供 jest 切片 eval 钉真代码
 *     （照 prologue.js 的 ==PROLOGUE_PURE_BEGIN/END== 先例；故函数用 function 声明，
 *      export 统一放在文件末尾——切片内不得出现 export 关键字）。
 */

// ==CHARCHRON_PURE_BEGIN==

const YAO_NAMES = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'];

function escapeHtml(text) {
    if (text == null) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function hexagramToYao(name) {
    // 简化六爻：仅做视觉占位，后续可接入真实卦象数据
    const patterns = {
        '水雷屯': [1, 0, 0, 0, 0, 1],
        '雷天大壮': [1, 1, 1, 0, 0, 1],
        '乾': [1, 1, 1, 1, 1, 1],
        '坤': [0, 0, 0, 0, 0, 0],
        '坎': [0, 1, 0, 0, 1, 0],
        '离': [1, 0, 1, 1, 0, 1]
    };
    return patterns[name] || [1, 0, 1, 0, 1, 0];
}

function renderYaoLines(name) {
    const yaos = hexagramToYao(name);
    return yaos.map(isYang =>
        `<div class="yao-line ${isYang ? 'yang' : 'yin'}"></div>`
    ).join('');
}

// Y-P3-★2A（2026-08-22 雷定音）：后天形相摘要——只注当前偏移+基线版本
//（段长预算纪律同 Prompt 段14：>0.5 偏阳 / <0.5 偏阴 / 0.5 临界省略；旧档无 houtian 整区省略）
function renderHoutianSummary(houtian) {
    if (!houtian || !houtian.yaoDrift) return '';
    const drifts = [];
    for (let i = 0; i < 6; i++) {
        const v = houtian.yaoDrift[String(i)];
        if (typeof v !== 'number') continue;
        if (v > 0.5) drifts.push(`${YAO_NAMES[i]}偏阳`);
        else if (v < 0.5) drifts.push(`${YAO_NAMES[i]}偏阴`);
    }
    if (!drifts.length) return '';
    const ver = houtian.manifestationBaseline?.version || 1;
    return `<div class="houtian-drift">${escapeHtml(drifts.join(' · '))}（基线 v${ver}）</div>`;
}

// Y-E3 观法二（2026-08-25 雷定音：先埋点后接线——链路验证通过，显示正式接线）：
// 后天变爻显影爻辞——manifestations = { yaoIndex: 显影文本 }（九为色：日/月/年复核覆写该爻后天显影）
// 长文折叠：显影文本亦可达数百字（雷 2026-09-15 目检），统一走 renderFoldableText
// @param {Object} [opts] - { expanded }：首条（爻位序）展开、其余折叠
function renderManifestations(manifestations, opts = {}) {
    if (!manifestations || typeof manifestations !== 'object') return '';
    const keys = Object.keys(manifestations).filter(k => manifestations[k]).sort((a, b) => Number(a) - Number(b));
    if (!keys.length) return '';
    const items = keys.map((k, i) => {
        const idx = Number(k);
        const expanded = !!opts.expandedFirst && i === 0;
        return `<div class="manifestation-item"><span class="manifestation-yao">${YAO_NAMES[idx] || '爻' + k}</span>${renderFoldableText(manifestations[k], expanded)}</div>`;
    }).join('');
    return `<div class="manifestations-list">${items}</div>`;
}

// Y-E3 观法二（2026-08-25 雷定音补）：后天变爻卦象变化——本命→当前变卦对照 + 当前卦六爻可视化（
// 不是只有显影文本，要看到卦象怎么变的；renderYaoLines 复用本命卦同款六爻渲染）
function renderAcquiredHexagramSection(acquired, congenitalHexName) {
    if (!acquired || typeof acquired !== 'object') return '';
    const currentHex = acquired.currentHexagram || '';
    if (!currentHex) return '';
    const yaoHtml = renderYaoLines(currentHex);
    const changeNote = (congenitalHexName && congenitalHexName !== currentHex)
        ? `${congenitalHexName} → ${currentHex}`
        : currentHex;
    return `<div class="acquired-hexagram-display"><div class="hexagram-yao">${yaoHtml}</div><span class="hexagram-name">${escapeHtml(currentHex)}</span></div><div class="acquired-change-note">${escapeHtml(changeNote)}</div>`;
}

// Y-P3-★2A：经历珠条目——condensedText + 爻位 + 变卦 from→to + 合并版数（Y-P1 孤珠成链）
// 长文折叠：经历珠正文可达数百字（雷 2026-09-15 目检），统一走 renderFoldableText
// @param {Object} [opts] - { expanded }：首条（最新）展开、其余折叠
function renderYaoBeadItem(bead, opts = {}) {
    const date = bead.gameDate || '';
    const text = bead.summary || '一段被遗忘的经历';
    const tags = [];
    if (bead.yaoName) tags.push(bead.yaoName);
    if (bead.fromHexagram && bead.toHexagram && bead.fromHexagram !== bead.toHexagram) {
        tags.push(`${bead.fromHexagram}→${bead.toHexagram}`);
    }
    if (bead.updateCount > 1) tags.push(`第${bead.updateCount}版`);
    const star = bead.isCoreMoment ? '⭐ ' : '';
    const tagHtml = tags.length ? `<div class="chronicle-yao-tags">${escapeHtml(tags.join(' · '))}</div>` : '';
    return `
        <div class="chronicle-item">
            <div class="chronicle-date">${star}${escapeHtml(date)}</div>
            ${renderFoldableText(text, !!opts.expanded)}
            ${tagHtml}
        </div>
    `;
}

// 变爻史条目标签（词表与后端同源：trigger 见 saveStateService.recordYaoChange 调用点；
// level 见 E3-PROMPT Step3 chen/day/month/unknown——未知一律不显示，不构造假值）
const YAO_TRIGGER_LABELS = {
    condense: '封珠凝练',
    dialogue: '对话',
    day: '日复核',
    month: '月复核',
    year: '年复核'
};

const YAO_LEVEL_LABELS = {
    chen: '辰',
    day: '日',
    month: '月'
};

// 变爻史列表（新→旧，最多 limit 条；空壳条目——无 from/to 卦名者——一律跳过，
// 防「空壳伪记录」上屏：HoutianStateEngine 注释实证空壳条目的存在）
function renderYaoHistoryList(yaoHistory, limit = 8) {
    const list = (Array.isArray(yaoHistory) ? yaoHistory : [])
        .filter(h => h && (h.fromHexagram || h.toHexagram));
    if (!list.length) return '';
    const items = list.slice(-limit).reverse().map(h => {
        const from = h.fromHexagram || '—';
        const to = h.toHexagram || from;
        const yao = Array.isArray(h.changedYao) && h.changedYao.length
            ? h.changedYao.map(i => YAO_NAMES[i] || `爻${i}`).join('·')
            : '';
        const level = YAO_LEVEL_LABELS[h.level] || '';
        const trigger = YAO_TRIGGER_LABELS[h.trigger] || '';
        const amount = (typeof h.driftAmount === 'number') ? `Δ${h.driftAmount.toFixed(2)}` : '';
        const meta = [yao, level, trigger, amount].filter(Boolean).join(' · ');
        return `<div class="yao-history-item"><div class="yao-history-change">${escapeHtml(from)} → ${escapeHtml(to)}</div>${meta ? `<div class="yao-history-meta">${escapeHtml(meta)}</div>` : ''}</div>`;
    }).join('');
    return `<div class="yao-history-list">${items}</div>`;
}

// 空态（宁缺勿破：不构造假值，给一句文言）
function renderChronicleEmpty(text) {
    return `<div class="char-chron-empty">${escapeHtml(text)}</div>`;
}

// ── 长文折叠（2026-09-15 雷目检后追加·纯前端零后端）──
// 动因：独白每辰一颗（同辰续命 append），单颗可达千字；全文直铺时一屏只放 1~2 条、20 条要滚十几屏。
// 机制：CSS `-webkit-line-clamp: 3` 折叠 + class 切换（**不截断字符串**——全文仍在 DOM，可选中复制/可 Ctrl+F 搜）。
// 默认态（雷定音 A 案）：**首条展开、其余折叠**（独白/经历均按"新→旧"排序 ⇒ 首条＝最新）。
const FOLD_THRESHOLD = 120;   // 约 3 行中文（680px 弹窗 · 12px 字号 ≈ 38 字/行）

/**
 * 可折叠正文
 * @param {String} text 纯文本（内部转义）
 * @param {Boolean} expanded 初始是否展开
 * @returns {String} HTML：短文本（≤阈值）不产生按钮；长文本产出 .char-chron-fold 包裹 + 展/收按钮
 */
function renderFoldableText(text, expanded = false) {
    const plain = text == null ? '' : String(text);
    if (plain.length <= FOLD_THRESHOLD) {
        return `<div class="char-chron-fold-body">${escapeHtml(plain)}</div>`;
    }
    return `
        <div class="char-chron-fold ${expanded ? 'is-expanded' : 'is-collapsed'}">
            <div class="char-chron-fold-body">${escapeHtml(plain)}</div>
            <button class="char-chron-toggle" type="button" aria-expanded="${expanded ? 'true' : 'false'}">${expanded ? '收 ⌃' : '展 ›'}</button>
        </div>
    `;
}

// ── 独白珠（MASTER-20260915-CHARCHRONICLE 批二）──
// 数据来源：GET /chronicle/v2/subjective-beads（本批加封珠闸：未封对话珠所在辰的独白不下发）
// 字段取法对齐观测台巡检口径（js/observatory/detail.js:861 renderSubjectivePanel）：
//   reasoning 全文优先，subjectiveVersions[ownerId].viewpoint 兜底（M1 截断摘要·契约登记 chronicle-v2.js:592）
const SHICHEN_NAMES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];

function formatSpacetimeLabel(spacetime) {
    const st = spacetime || {};
    if (st.year == null) return '';
    const h = Number.isInteger(st.hour) ? st.hour : 0;
    return `${st.year}年${st.month}月${st.day}日 · ${SHICHEN_NAMES[h % 12] || '子'}时`;
}

/**
 * 独白条目
 * @param {Object} bead - 主观珠
 * @param {String} visibility - 'full'（reasoning 全文）| 'summary'（viewpoint 摘要）| 'hint'（仅态不给字）
 *   缘相分层可见性由 index.js 的 resolveMonologueVisibility 决定；v0 恒 'full'（接口位·见设计稿 §四.3）
 * @param {Object} [opts] - { expanded }：长文折叠初始态（首条展开＝最新·雷定音 A 案）
 */
function renderMonologueItem(bead, visibility = 'full', opts = {}) {
    const sub = (bead && bead.subjective) || {};
    const ownerId = bead && bead.ownerId;
    const vp = bead && bead.subjectiveVersions && ownerId ? bead.subjectiveVersions[ownerId] : null;
    const fullText = sub.reasoning || '';
    const summaryText = (vp && vp.viewpoint) || '';
    const timeLabel = formatSpacetimeLabel(bead && bead.spacetime);
    const hex = (bead && bead.yaoProfile && bead.yaoProfile.hexagram) || '';
    const resonance = sub.resonance || {};
    const meta = [];
    if (hex) meta.push(`卦象：${hex}`);
    if (resonance.dominantLayer) meta.push(`共振：${resonance.dominantLayer} · ${resonance.beadsCount || 0}帧`);
    const drillCount = Array.isArray(sub.drillMemories) ? sub.drillMemories.length : 0;
    const drillReason = (sub.drillTrigger && sub.drillTrigger.reason) || '';

    let bodyHtml;
    if (visibility === 'hint') {
        bodyHtml = '<div class="monologue-hint">她似有思虑，其心不可尽知。</div>';
    } else if (visibility === 'summary') {
        bodyHtml = summaryText
            ? renderFoldableText(`她刚才在想：“${summaryText}”`, opts.expanded)
            : '<div class="monologue-hint">她似有思虑，其心不可尽知。</div>';
    } else {
        // full：reasoning 全文优先；缺则回退 viewpoint 摘要（勿构造假值——两皆空则不出正文）
        // 引语与正文**同段**（不另起一行）——折叠 3 行时读作一整句更自然
        const text = fullText || summaryText;
        bodyHtml = text
            ? renderFoldableText(`她刚才在想：“${text}”`, opts.expanded)
            : '<div class="monologue-hint">此辰心思未留字。</div>';
    }

    return `
        <div class="monologue-item">
            <div class="monologue-head">
                <span class="monologue-time">${escapeHtml(timeLabel)}</span>
                ${meta.length ? `<span class="monologue-meta">${escapeHtml(meta.join('　'))}</span>` : ''}
            </div>
            ${bodyHtml}
            ${drillCount > 0 ? `<div class="monologue-drill">❄ 冷层记忆 ${drillCount} 帧${drillReason ? `（触发：${escapeHtml(drillReason)}）` : ''}</div>` : ''}
        </div>
    `;
}

// ==CHARCHRON_PURE_END==

export {
    escapeHtml,
    hexagramToYao,
    renderYaoLines,
    renderHoutianSummary,
    renderManifestations,
    renderAcquiredHexagramSection,
    renderYaoBeadItem,
    renderYaoHistoryList,
    renderChronicleEmpty,
    renderMonologueItem,
    renderFoldableText,
    formatSpacetimeLabel
};
