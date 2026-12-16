/**
 * summarySanitizer —— 「摘要净化」的**单一入口**（TD-20261001-T4BUILD · D-6 甲案）
 *
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * ★定音与边界（负责人 2026-10-01「T4 的文档我看了可以定音……按照推荐案继续」）
 *   = `TD-20260930-T4_设计三件（候定音）.md` §件二 **D-6 = 丙 + 甲**：
 *     · **丙** = 订正过期读数（「全仓仅 2 个净化器」→ 实测 **5 处实现**）
 *     · **甲** = **只统一入口 · 不切换调用方**（★D-6-Q3 已定音：**允许"先立起来、暂不生效"的层**）
 *   ⇒ ★★**本模块本批"存在但不生效"**：三个 profile **逐字搬运**今天的实现，**不切换任何调用方**。
 *      ★**生产调用点 = 0**（V-3 的读数）—— 照 `dahuang-build-with-docs` §二之补③：
 *        **"本批不使其生效"必须在档里明写**，回执 `TD-20261001-T4BUILD_P2施工回执_小地道.md` 已写。
 *
 * ── ★「只搬不改」的承重纪律（⑤-19 / ⑦）─────────────────────────────────────────────────
 *   ① 三个 profile 的**正则、顺序、缺省值**逐字保留今天的实现（见各函数上方逐字出处）；
 *   ② ★**契约面一个字不动**：`cap=180`（D-6 甲）/ `slice(0, 80)` / `ROAD_CLIP`（均在调用方，本模块不碰）；
 *   ③ ★**不在此模块内写日志** —— 旧实现的 `Logger.info('[Consolidation] 日凝练 summary 已清洗污染内容…')`
 *      是**旧调用方的副作用**，本批不搬（搬了就等于"切换调用方"了）；对拍只对**输出串**（V-2）。
 *
 * ── ★「净化」的语义边界（★D-6 §六-4 明写：这是**语义题**，本模块**不回答**）──────────────
 *   ★**不治路径**、★**不治场景名**、★**不治存量脏数据**、★**不治 `substring(0,80)` 显示截断**。
 *   ★"该剥什么"= D-6-Q2（问题 β），**负责人未答** ⇒ 本模块**只固化现状，不扩张能力**。
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 */

/** 档位名（★显式命名·D-6 甲案「显式命名每种档位」） */
const PROFILES = Object.freeze({
  /** 珠摘要（判官面）：剥半截 JSON 壳 + 压空白 + 截 cap —— 逐字搬 `decisionJudge.js:78-99 _cleanSummary` */
  BEAD: 'bead',
  /** 凝练摘要（写/凝练面）：剥元话语行 /【】段落标记行 /◆ 角色块行 + 折叠空行 —— 逐字搬 `qualityCore.js:318-333` */
  CONDENSATION: 'condensation',
  /** 天下大势前缀（Prompt 装配面）：只剥 `^⚡ 天下大势[：:]` —— 逐字搬 `promptAssembler.js:631`（设计稿时点 :628）那两行 */
  PREFIX: 'prefix'
});

const PROFILE_NAMES = Object.freeze(Object.values(PROFILES));

/** 各 profile 的**逐字出处**（★追溯用引用·不新造载体）
 *  ★行号纪律（判例 §二之补⑪③「现行行号 / 改动前行号」）：下列为 **2026-10-01 现行行号**；
 *    其中 `prefix` 档的落点在 **并发批 `TD-20261001-D8SWEEP`**（删 `promptAssembler.LAYER_NAMES` 死表）落地后
 *    **下移 +3** —— 设计稿（`TD-20260930-T4`）时点写的是 `:628`，**现行 = `:631`**。
 */
const PROFILE_SOURCES = Object.freeze({
  [PROFILES.BEAD]: 'backend/services/decisionJudge.js:78-99（`_cleanSummary`·现行行号·未漂）',
  [PROFILES.CONDENSATION]: 'backend/services/consolidation/qualityCore.js:318-333（`_sanitizeCondensationSummary`·现行行号·未漂）',
  [PROFILES.PREFIX]: 'backend/services/promptAssembler.js:631（内联 `cleanSummary`；设计稿时点 :628 · 并发 D8SWEEP 批 +3）'
});

/**
 * bead 档 —— **逐字**搬自 `decisionJudge.js:78-99`（只把 `function` 提到模块级·函数体一行未改）
 * @param {*} raw
 * @param {Number} cap
 * @returns {String}
 */
function sanitizeBeadSummary(raw, cap = 180) {
  let s = String(raw || '').trim();
  if (!s) return '';
  // ★含 JSON 壳（可能前面还挂着"银蕊此刻："这类前缀 ⇒ 不能只判 startsWith('{')）
  const braceIdx = s.indexOf('{');
  if (braceIdx >= 0) {
    const prefix = s.slice(0, braceIdx).trim();
    const tail = s.slice(braceIdx);
    let inner = '';
    try {
      const o = JSON.parse(tail);
      inner = String(o.present || o.summary || o.text || o.say || '').trim();
    } catch (_) {
      // 半截 JSON（解析不了）：抓 "present":"…" 的值
      const m = tail.match(/"(?:present|summary|text|say)"\s*:\s*"([\s\S]*?)"\s*(?:,|})/);
      inner = m ? m[1] : '';
    }
    s = inner ? ((prefix ? prefix + ' ' : '') + inner) : (prefix || s);   // 取不到 ⇒ 丢掉 JSON 壳
  }
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > cap ? s.slice(0, cap) + '…' : s;
}

/**
 * condensation 档 —— **逐字**搬自 `qualityCore.js:318-333`（★唯一的删减 = 那行 `Logger.info`，见文件头 ③）
 * @param {*} raw
 * @returns {String}
 */
function sanitizeCondensationSummary(raw) {
  if (!raw || typeof raw !== 'string') return raw || '';
  let s = raw.trim();
  // 1. 元话语行
  s = s.replace(/^(用户要求|我应该|我需要|我们将|所以，|不过，|但是，|首先，|接下来，)[^\n]*\n?/gm, '');
  // 2. 【】段落标记行
  s = s.replace(/^【[^】]+】[^\n]*\n?/gm, '');
  // 3. 独立 ◆ 角色块行
  s = s.replace(/^◆\s*[^\n]*\n?/gm, '');
  // 4. 折叠多余空行
  s = s.replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

/**
 * prefix 档 —— **逐字**搬自 `promptAssembler.js:628`（`rawSummary.replace(...).trim()`）
 * @param {*} raw
 * @returns {String}
 */
function sanitizeWorldTrendPrefix(raw) {
  const rawSummary = raw || '';
  return rawSummary.replace(/^⚡\s*天下大势[：:]\s*/, '').trim();
}

/**
 * 单一入口
 * @param {*} raw
 * @param {String} profile 见 `PROFILES`
 * @param {Object} [opts] `{ cap }`（仅 bead 档消费）
 * @returns {String}
 */
function sanitize(raw, profile, opts = {}) {
  switch (profile) {
    case PROFILES.BEAD: return sanitizeBeadSummary(raw, opts.cap === undefined ? 180 : opts.cap);
    case PROFILES.CONDENSATION: return sanitizeCondensationSummary(raw);
    case PROFILES.PREFIX: return sanitizeWorldTrendPrefix(raw);
    default: throw new Error(`summarySanitizer: 未知档位 "${profile}"（合法值：${PROFILE_NAMES.join(' / ')}）`);
  }
}

module.exports = {
  sanitize,
  sanitizeBeadSummary,
  sanitizeCondensationSummary,
  sanitizeWorldTrendPrefix,
  PROFILES,
  PROFILE_NAMES,
  PROFILE_SOURCES
};
