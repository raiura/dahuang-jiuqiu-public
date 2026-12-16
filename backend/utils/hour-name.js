/**
 * 时辰名·**唯一来源**（BATCH E · 时辰口径补漏）
 *
 * ── 为什么要有这个文件（判例㉑「不新造第二套」）──────────────────────────────
 *   `hourName` 字段在工程里长期存在**两种形状**：
 *     · **带时**：`'子时'`（`dialogueBeadService._hourName`、`objectSixStates.HOUR_NAMES`、
 *                `seed-world-beads` 等**多数写入侧**，也是库存数据的实际形状）
 *     · **裸**：  `'子'`  （`dialogueService` 写入侧、`promptAssembler.HOUR_NAMES` 兜底）
 *   两种形状混用已造成三类真缺陷（2026-09-17 实封珠复盘）：
 *     ① `promptAssembler._formatSpacetimeLabel` 再补一个「时」⇒ 渲染出 `子时时`；
 *     ② `ScriptwriterAgent` 直接用 `hour + '时'` ⇒ 导演提示词印裸序号 `4时`；
 *     ③ ★`yaoExperienceService._branchToHourIndex` 映射表只认裸地支 ⇒ 传 `'辰时'`
 *        静默 `?? 0` 落成**子时**（错值不报错，违反④「无据不判」）。
 *
 * ── 口径（本文件即宪法在该字段上的执行）──────────────────────────────────
 *   · **存储形状统一为「带时」**（`'辰时'`）——与库存多数数据一致，避免批量改存量。
 *   · **裸地支**只作为"内部查表键"，对外一律经本文件转换。
 *   · 非法/缺失：`toBranch` 返回 `null`（**不静默兜底**，由调用方决定并留痕）。
 *
 * @module utils/hour-name
 */

'use strict';

/** 十二地支（**裸**·索引 = 辰序号 0..11，与 `birthTime.hour` 同口径） */
const HOUR_BRANCHES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];

/** 十二时辰（**带时**·索引 = 辰序号 0..11） */
const HOUR_NAMES = HOUR_BRANCHES.map(b => `${b}时`);

/**
 * 辰序号 → 时辰名（带时）
 * @param {number} hour 0..11
 * @returns {string|null} 如 `'辰时'`；越界/非整数 ⇒ null
 */
function hourNameOf(hour) {
  if (typeof hour !== 'number' || !Number.isInteger(hour) || hour < 0 || hour > 11) return null;
  return HOUR_NAMES[hour];
}

/**
 * 任意形状 → 裸地支（内部查表键）
 * @param {string} raw  `'辰时'` / `'辰'` / 其它
 * @returns {string|null} 裸地支；无法识别 ⇒ null（**不兜底**）
 */
function toBranch(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const stripped = s.endsWith('时') ? s.slice(0, -1) : s;
  // 兼容「子时」「子」「子時」等；只取第一位地支
  const head = stripped.slice(0, 1);
  return HOUR_BRANCHES.includes(head) ? head : null;
}

/**
 * 任意形状 → 规范显示（**恰好一个「时」**）——渲染侧唯一入口
 * @param {string} raw 库存 `hourName`（可为两种形状）
 * @param {number} [hour] 兜底用辰序号（`raw` 不可识别时）
 * @returns {string} 如 `'辰时'`；全不可用 ⇒ `''`
 */
function toDisplayHour(raw, hour) {
  const b = toBranch(raw);
  if (b) return `${b}时`;
  const byIndex = hourNameOf(hour);
  return byIndex || '';
}

/**
 * 任意形状 → 辰序号（0..11）——**取代裸查表**
 * @param {string} raw
 * @param {number} [hour] 兜底辰序号
 * @returns {{hour: number, resolved: boolean, source: 'name'|'index'|'none'}}
 *   `resolved=false` 时调用方**必须留痕**（④「无据不判」）
 */
function toHourIndex(raw, hour) {
  const b = toBranch(raw);
  if (b) return { hour: HOUR_BRANCHES.indexOf(b), resolved: true, source: 'name' };
  const h = Number(hour);
  if (Number.isInteger(h) && h >= 0 && h <= 11) return { hour: h, resolved: true, source: 'index' };
  return { hour: 0, resolved: false, source: 'none' };
}

module.exports = {
  HOUR_BRANCHES,
  HOUR_NAMES,
  hourNameOf,
  toBranch,
  toDisplayHour,
  toHourIndex
};
