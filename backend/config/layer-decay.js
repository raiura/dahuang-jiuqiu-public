/**
 * 分层遗忘曲线（BATCHD · 甲案/乙案的时间常数与公式**唯一来源**）
 *
 * ── 定音（雷 2026-09-17·按主会话推荐定音）──────────────────────────────────
 *   D-a **τ 表**：辰 1 · 日 7 · 月 30 · 年 360 · 世 9000 · 运 36000 · 会/元 ∞（单位：游戏内**天**）
 *   D-c **复习效应**：`decayFactor` 被访问（回忆）时**回升到 1.0**，此后按其所在层曲线继续衰减。
 *
 * ── 与既有实现的关系（★判例㉑：不新造第二套）────────────────────────────────
 *   · 现役 `xiangResonance.computeTimeDecay(daysAgo) = exp(-daysAgo/30)` 是**全局单曲线**；
 *     本文件把它**降级为"未知层兜底"**（`FALLBACK_TAU_DAYS = 30`，与旧值逐字相等）。
 *   · 新入口 `computeLayerTimeDecay(layer, daysAgo)` 是**唯一**新增调用点；调用方一律用它。
 *
 * ── ★与 `会典/FadeMem_珠子记忆消退协议.md` §三 的**订正关系**（重要）───────────
 *   原档 §三 预写：`score = baseScore × accessStats.decayFactor × computeTimeDecay(daysAgo)`
 *   ——即**乘法并存**。★照此实现会**双重衰减**（同一段时间被算两次），属"同一语义两处各算一次"的
 *   同族风险。⇒ 本批按雷定音改为**互补而非相乘**：
 *     · `decayFactor`（珠子级·**分层**）= 从 `lastAccessed` 起的实际巩固度衰减（主）
 *     · `computeTimeDecay`（全局）        = **仅兜底**：珠子未通电（无 `lastAccessed`）时按全局 τ 算
 *   ⇒ `decay = 通电 ? decayFromLastAccess : computeTimeDecay(daysAgo)`（**二选一**，不相乘）。
 *   ★该订正已回写 FadeMem 档（同批）。
 *
 * ── 为什么 τ 表长这样（直觉）────────────────────────────────────────────────
 *   · 辰（今辰之事）：**隔天就淡**（τ=1 天）——"昨天那个时辰的细节"本就不该长期占预算；
 *   · 日/月/年：逐级变慢（7 / 30 / 360）；
 *   · 年→世跨一个数量级（360 → 9000 ≈ 5 世）——"那一世"是底色，不该按日淡；
 *   · 运（≈百年尺度）36000 ≈ 百年；
 *   · **会/元 = 底色·不衰减**（τ=∞ ⇒ decay 恒 1）——世界观级的东西不该被遗忘曲线杀掉。
 *
 * @module config/layer-decay
 */

'use strict';

/** 层号 → 该层一格代表多少年（与 `config/time-hierarchy` 同源·不另抄一份） */
const TH_NS = require('./time-hierarchy');
const TH = TH_NS.TIME_HIERARCHY;

/** ★D-a 定音 τ 表（单位：**游戏内天**）——`Infinity` = 不衰减 */
const LAYER_DECAY_TAU_DAYS = {
  1: 1,          // 辰
  2: 7,          // 日
  3: 30,         // 月
  4: 360,        // 年
  5: 9000,       // 世（30 年/世 ⇒ ≈5 世）
  6: 36000,      // 运（360 年/运 ⇒ ≈100 年）
  7: Infinity,   // 会（不衰减·底色）
  8: Infinity    // 元（不衰减·底色）
};

/** 未知层兜底 τ：**与旧全局值逐字相等**（`exp(-d/30)`）——保证"未标注层"行为零变化 */
const FALLBACK_TAU_DAYS = 30;

/** 一天 = 多少「年」（用于把 daysAgo 与该层的年尺度对齐·保留给将来按层内粒度衰减用） */
const DAYS_PER_YEAR = TH.MONTH_PER_YEAR * TH.DAY_PER_MONTH;

/** BATCH F-2：游戏内天数轴（**唯一轴**·现实时间不混入）——委托 `config/time-hierarchy` */
const toGameDayAxis = TH_NS.toGameDayAxis;
const gameDaysAgo = TH_NS.gameDaysAgo;

/**
 * 取某层的时间常数（天）
 * @param {number} layer 1..8；非法/缺省 ⇒ 兜底 τ
 * @returns {number} τ（天）或 Infinity
 */
function tauOfLayer(layer) {
  const k = Number(layer);
  if (!Number.isFinite(k)) return FALLBACK_TAU_DAYS;
  const tau = LAYER_DECAY_TAU_DAYS[Math.trunc(k)];
  return tau === undefined ? FALLBACK_TAU_DAYS : tau;
}

/**
 * ★唯一入口：**分层**时间衰减
 * @param {number} layer - 珠所在层（1 辰 … 8 元）
 * @param {number} daysAgo - 距"此刻"的游戏内天数（≤0 ⇒ 1.0）
 * @returns {number} 0~1
 */
function computeLayerTimeDecay(layer, daysAgo) {
  if (!Number.isFinite(daysAgo) || daysAgo <= 0) return 1.0;
  const tau = tauOfLayer(layer);
  if (tau === Infinity) return 1.0;          // 会/元：底色·不衰减
  return Math.exp(-daysAgo / tau);
}

/**
 * 珠子级**实际巩固度**（D-c 复习效应 · ★BATCH F-2 改**纯游戏时间**口径）
 *
 * 语义：`decayFactor` 在**被回忆**时回升到 1.0（与回忆锚同批写入），
 * 此后按**珠子所在层**的曲线继续衰减 ⇒ 读侧用它即可得到"此刻的巩固度"。
 *
 * ★★BATCH F-2（雷 2026-09-17 定音）：「巩固度我们**按游戏时间内算**，**现实时间我们不要混入
 *   游戏内**。容易造成历法的混乱。」⇒ 本函数的轴**只能是游戏内天数**：
 *     · 回忆锚 = `accessStats.lastAccessedGameDays`（**游戏内天数**·由 `time-hierarchy.toGameDayAxis` 得）
 *     · `daysAgo = nowDays − 锚`（**纯游戏时间差**）
 *   `accessStats.lastAccessed`（现实时间戳）**降级为诊断专用**，**不参与任何计算**。
 *
 * ★兼容存量：无 `lastAccessedGameDays`（含只有现实戳的旧数据）⇒ 视为**未通电** ⇒ 返回 `null`
 *   （调用方据此回落"按层曲线 + 珠子自身游戏时间"算 ⇒ 仍**不含现实时间**，只是少了"复习重置"）。
 *
 * @param {Object} accessStats - `bead.accessStats`
 * @param {number} layer
 * @param {number} nowDays - 此刻的**游戏内天数轴**（缺 ⇒ null·未通电）
 * @returns {number|null} 0~1，或 null（未通电 / 无游戏钟）
 */
function computeBeadDecayFactor(accessStats, layer, nowDays) {
  try {
    if (!accessStats) return null;
    const anchor = accessStats.lastAccessedGameDays;
    if (!Number.isFinite(anchor)) return null;          // ★不再回退现实时间戳
    if (!Number.isFinite(nowDays)) return null;         // 无游戏钟 ⇒ 不猜（调用方留痕）
    const daysAgo = Math.max(0, nowDays - anchor);      // 纯游戏内天差
    return computeLayerTimeDecay(layer, daysAgo);
  } catch (_) {
    return null;
  }
}

module.exports = {
  LAYER_DECAY_TAU_DAYS,
  FALLBACK_TAU_DAYS,
  DAYS_PER_YEAR,
  tauOfLayer,
  computeLayerTimeDecay,
  computeBeadDecayFactor,
  // ★BATCH F-2：游戏内天数轴（衰减与日距**同一根轴**·判例㉑）
  toGameDayAxis,
  gameDaysAgo
};
