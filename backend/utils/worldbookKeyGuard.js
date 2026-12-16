/**
 * ★★世界书「键表纪律」护栏（TD-20261016 世界书第一批 · 件 3）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * ★判据（★施工令 D3「键表纪律（修正版）」+ Lead 2026-10-16 交办口径）
 * ═══════════════════════════════════════════════════════════════════════════
 * 违规 ⇔ **(a) 键长 < 3 ∧ 以通名字收尾**  **或**  **(b) 键 ∈ 通名黑名单**
 *
 * ★★**绝不是**「不得含通名字」—— ★那会**误废** `落星谷`/`落星剑宗`/`星落镇`/`宗门大比`/`冰龙脉`
 *   等**合法"专名+通名"键**（★原草案「键长 ≥3」会误废 **29 个合法 2 字键**；本修正版只命中 4 个真违规）。
 *
 * ★为什么立这条（★负责人红线判据 · **必须在回执里写明**）：
 *   ★"删通名键"**形式上是收窄触发面** ⇒ 须与"加宽限制·不收窄窗口"的关系分辨：
 *     ★那是"不许为让读数好看而**缩小她该看到的信息**"；
 *     ★而**单独成键的通名**注入的是**误召回的错误内容**（★不是"她该看到的"）⇒ ★属**纠错**。
 *   ⇒ ★**但形式上是收窄** ⇒ ★故本批**只删【有铁证误命中 100% ∧ 真命中 0】的那一个（`落星`）**；
 *     ★`山谷`/`皇族`/`神朝`/`剑宗`（及 `北寒`）**只登记·不删**（★待负责人定音）。
 *   ⇒ ★本模块**只防"新写入"**（写口护栏）· ★**不回溯存量**（存量违规由上面的清单登记）。
 *
 * ★本模块**纯函数 · 零 IO · 零库写**。
 */

'use strict';

/** 通名黑名单（★"单独成键"才算违规 —— 不作子串判定） */
const COMMON_NOUNS = ['镇', '城', '宗', '谷', '山', '宫', '殿', '阁', '楼', '脉', '门', '派', '朝', '族'];

/** 单独成键的最小长度（★低于它 ∧ 以通名收尾 ⇒ 违规） */
const MIN_STANDALONE_LEN = 3;

/**
 * 校验一组世界书键
 *
 * @param {string[]} keys
 * @param {{allowExisting?: string[]}} [options]
 *   ★`allowExisting` = **存量已违规的键**（★祖父条款：已存在的不拦·只拦**新引入**的）
 *   —— ★这是"只对新写入生效·不回溯存量"的落地：否则**编辑一条已含 `山谷` 的条目会被整体卡死**
 * @returns {{ok:boolean, violations:Array<{key:string,reason:string}>, normalized:string[]}}
 */
function checkWorldbookKeys(keys, options = {}) {
  const raw = Array.isArray(keys) ? keys : (keys === undefined || keys === null ? [] : [keys]);
  const allow = new Set((options.allowExisting || []).map((k) => String(k).trim()));
  const violations = [];
  const normalized = [];

  for (const k0 of raw) {
    const k = (typeof k0 === 'string') ? k0.trim() : String(k0 == null ? '' : k0).trim();
    if (!k) {
      violations.push({ key: String(k0), reason: '空键 / 纯空白键' });
      continue;
    }
    normalized.push(k);

    // ★祖父条款：存量已违规的键 ⇒ 不拦（只拦"新引入"）
    if (allow.has(k)) continue;

    // ★(b) 精确等于某通名
    if (COMMON_NOUNS.includes(k)) {
      violations.push({ key: k, reason: `通名【${k}】单独成键（★应写成"专名+通名"，如「${k === '谷' ? '落星谷' : '星落' + k}」）` });
      continue;
    }
    // ★(a) 键长 < 3 ∧ 以通名收尾
    const last = k.slice(-1);
    if (k.length < MIN_STANDALONE_LEN && COMMON_NOUNS.includes(last)) {
      violations.push({ key: k, reason: `键长 ${k.length} < ${MIN_STANDALONE_LEN} 且以通名【${last}】收尾 ⇒ 疑为"通名单独成键"` });
    }
  }
  return { ok: violations.length === 0, violations, normalized };
}

/** 人读的违规摘要（★用于 400 文案 · 逐键点明） */
function describeViolations(violations) {
  return violations.map((v) => `「${v.key}」：${v.reason}`).join('；');
}

module.exports = { checkWorldbookKeys, describeViolations, COMMON_NOUNS, MIN_STANDALONE_LEN };
