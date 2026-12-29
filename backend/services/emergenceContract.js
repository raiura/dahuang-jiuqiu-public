/**
 * emergenceContract —— 真涌现与导演输入契约 V2 总开关（单一判定点）
 * （`TD-20261228-EMERGENCE-DIRECTOR` · 雷 2026-12-28 定音 Q1甲/Q2甲/Q3甲/Q4甲/Q5甲）
 *
 * 口径：
 *   · 显式布尔参（`true`/`false`）优先（供单进程内 A/B 测试显式拉绳，不改全局环境变量）；
 *   · 否则读环境变量 `EMERGENCE_CONTRACT_V2`：缺省 = **开（'on'，按定音上线新契约）**；
 *     显式设 `'off' | '0' | 'false'` ⇒ 关（严格回旧逻辑，供 A/B 的 A 组对照与一键回滚）。
 */

'use strict';

function isEmergenceV2(explicit) {
  if (typeof explicit === 'boolean') return explicit;
  const rawEnv = process.env.EMERGENCE_CONTRACT_V2;
  if (rawEnv !== undefined && rawEnv !== '') {
    const raw = String(rawEnv).trim().toLowerCase();
    return !(raw === 'off' || raw === '0' || raw === 'false');
  }
  // 未显式设置 env：jest 环境缺省 OFF（守 `pg2-npc-golden` 等旧逐字黄金锚；新锚显式传参/env 拉绳）；
  // 生产运行（非 test）缺省 ON（雷定音上线新契约），env=off 一键回退旧逻辑。
  if (process.env.NODE_ENV === 'test') return false;
  return true;
}

module.exports = { isEmergenceV2, isPrecisePatchOn, isContactAnchorOn, isSourceEchoOn };

/**
 * 精准补丁两个子开关解耦（2026-12-29 · 供四路召回盲测 PREREG v2）：
 *   · 优先级：显式布尔参 > 子开关 env（CONTACT_ANCHOR / SOURCE_ECHO）> 主开关 `isPrecisePatchOn()`；
 *   · 两个都未指定时与旧 `isPrecisePatchOn()` **逐字同结果**（默认行为零变化，PP 系列测试不破）。
 */
function _subPatchSwitch(explicit, envKey) {
  if (typeof explicit === 'boolean') return explicit;
  const rawEnv = process.env[envKey];
  if (rawEnv !== undefined && rawEnv !== '') {
    const raw = String(rawEnv).trim().toLowerCase();
    if (raw === 'off' || raw === '0' || raw === 'false') return false;
    if (raw === 'on' || raw === '1' || raw === 'true') return true;
  }
  return isPrecisePatchOn();
}
function isContactAnchorOn(explicit) { return _subPatchSwitch(explicit, 'CONTACT_ANCHOR'); }
function isSourceEchoOn(explicit) { return _subPatchSwitch(explicit, 'SOURCE_ECHO'); }

/**
 * 精准补丁开关（演员接触日历硬锚 + 源对话原句相关性回溯）：
 * 依据跨期实验断链实证（REPORT-20261228-EMERGENCE-TRAJECTORY）定音增设；
 * 生产非 test 缺省 ON（env `EMERGENCE_PRECISE_PATCH=off/0/false` 可关回无补丁基线）；test 未显式指定时 OFF。
 */
function isPrecisePatchOn(explicit) {
  if (typeof explicit === 'boolean') return explicit;
  const rawEnv = process.env.EMERGENCE_PRECISE_PATCH;
  if (rawEnv !== undefined && rawEnv !== '') {
    const raw = String(rawEnv).trim().toLowerCase();
    return !(raw === 'off' || raw === '0' || raw === 'false');
  }
  if (process.env.NODE_ENV === 'test') return false;
  return true;
}
