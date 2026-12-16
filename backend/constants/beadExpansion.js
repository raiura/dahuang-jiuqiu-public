/**
 * 辰珠展开态共享基座（TD-20260915-MOVEMENT-PHASE 案C · 雷 2026-09-15 定音 §八同源同构约束）
 *
 * 同源同构：一次世界呼吸 = 1 辰；移动珠与对话珠同封一颗辰珠，内部多息展开，9 息阳极封顶。
 *   - 元册 24（对话辰珠展开态本体论）/ 25（贞定·四境·九息）/ 26（对话珠→移动珠衔接）
 *   - 移动辰珠设计定稿 v1.0（docs/归藏/运志/移动珠子设计计划/）
 *
 * ★本基座只定义「两套词表各自的位置」+「共享的展开态结构」，
 * ★不合并两套词表（语义域不同：open/append/closed 是珠生命周期；departure/…/mutation 是叙事相位）。
 * ★C-5 乙（雷 2026-10-23 裁定「删词表」）：原五相里的 **`redirect`（改道）已退役** ——
 *   它自 2026-10-19 起就是**死状态**（`breathController.determinePhase` 四分支从不返回它；
 *   生产库实测 0 颗移动珠含该相）。★**留痕可追溯**：原词表项、渲染模板、label、权重映射的
 *   原文与**反向补丁**逐条保留在 `docs/世录/施工令/TD-20261023-REDIRECT-RETIRE_改道相位退役登记.md`，
 *   随时可按该档 §四「怎么恢复回来」原样加回。本批**只删死状态，不改任何行为逻辑**。
 *
 * 词表权威落点（消费/写入端一律引用本模块常量，禁止字面量——grep 可验）：
 *   1. 移动珠叙事相位（四相·原五相，`redirect` 已退役）：schema 权威 = models/chronicle-v2.js · movementMeta.segments[].phase enum
 *      设计原文 = 《移动辰珠设计定稿 v1.0》
 *      前端消费 = public/js/map-window.js（PHASE_NAMES 注记）· js/observatory/beads.js（PHASE_NAMES 注记）
 *   2. 对话珠生命周期相位（VRC 层）：schema 权威 = models/chronicle-v2.js · vrc.dialogue_meta.phase enum
 *      ★核查结论（本批 C-1）：元册 25 的「四境」entry/deep/mutation/exit ≠ 该字段——
 *      四境是叙事境相层，不落库于 chronicle-v2，由 dialogueBeadService 封珠账本按
 *      DIALOGUE_PHASE_TO_REALM 派生写入 userSave.data.orchestration.scenes[].phase（锣鼓经谱）。
 *      （会典《千目凝珠·分布式叙事架构》「dialogue_meta.phase: entry|deep|mutation|exit」与库内
 *      实况不符——库内权威为 open/append/closed，四境经映射派生；此偏差已登记，文档修订另案。）
 *   3. 共享展开态结构：相位数组 + 9 息封顶（MAX_BREATHS）+ 截断/悬置标记
 *      （移动珠 movementMeta.isIncomplete ⇔ 对话珠 vrc.dialogue_meta.closeReason='interrupted' 悬置）
 */

// ── 共享展开态结构 ─────────────────────────────────────────────
/** 阳极封顶：一颗辰珠内部最多展开 9 息（移动珠与对话珠同构） */
const MAX_BREATHS = 9;

// ── 词表一：移动珠叙事相位（四相·原五相，`redirect` 已退役 C-5 乙）─────────
// 权威 enum：models/chronicle-v2.js · movementMeta.segments[].phase enum
// 语义：启程 / 旅途（含「途经」——途经 ⊂ 旅途，不单列相位，细节由 text 承载）/ 抵达 / 爻变
// ★已退役：改道（redirect）—— 见本文件头注与 TD-20261023-REDIRECT-RETIRE 退役登记档
const MOVEMENT_PHASE = Object.freeze({
  DEPARTURE: 'departure',
  JOURNEY: 'journey',
  ARRIVAL: 'arrival',
  MUTATION: 'mutation'
});
const MOVEMENT_PHASES = Object.freeze(Object.values(MOVEMENT_PHASE));

// ── 词表二：对话珠生命周期相位（VRC 层三态）────────────────────
// 权威 enum：models/chronicle-v2.js vrc.dialogue_meta.phase
// 语义：开珠 / 续珠 / 封珠（珠生命周期，非叙事境相）
const DIALOGUE_PHASE = Object.freeze({
  OPEN: 'open',
  APPEND: 'append',
  CLOSED: 'closed'
});
const DIALOGUE_PHASES = Object.freeze(Object.values(DIALOGUE_PHASE));

// ── 派生层：对话四境（元册 25 · 入境/深境/变境/出境）───────────
// 非落库词表：由 VRC 生命周期相位派生，写入编排账本 data.orchestration.scenes[].phase
// （YAO-DIR-EMOTION-A3，2026-08-24 雷定音：open→entry / append→deep / closed→exit；
//   mutation（变境）由叙事张力触发预留，当前无派生来源）
const DIALOGUE_REALM = Object.freeze({
  ENTRY: 'entry',
  DEEP: 'deep',
  MUTATION: 'mutation',
  EXIT: 'exit'
});
const DIALOGUE_PHASE_TO_REALM = Object.freeze({
  [DIALOGUE_PHASE.OPEN]: DIALOGUE_REALM.ENTRY,
  [DIALOGUE_PHASE.APPEND]: DIALOGUE_REALM.DEEP,
  [DIALOGUE_PHASE.CLOSED]: DIALOGUE_REALM.EXIT
});

// ── #5b 移动珠落库失败·凝缩存证契约 ────────────────────────────
// 形态：beadType='movement' · movementMeta.isCondensed=true · breathCount=1 · 不含 segments
//       （不触发 segments[].phase enum 校验）· metadata.movementRecordFailed=true
// 响亮：Logger.warn + probe('movement-bead-fail') + 观测台/地图面板显「该次移动记录失败」
const MOVEMENT_FAILURE = Object.freeze({
  SUMMARY: '（移动记录失败·凝缩存证）',
  FLESH: 'AI 叙事不可用时的回退存证',
  DISPLAY: '⚠ 该次移动记录失败（凝缩存证）',
  PROBE: 'movement-bead-fail'
});

module.exports = {
  MAX_BREATHS,
  MOVEMENT_PHASE,
  MOVEMENT_PHASES,
  DIALOGUE_PHASE,
  DIALOGUE_PHASES,
  DIALOGUE_REALM,
  DIALOGUE_PHASE_TO_REALM,
  MOVEMENT_FAILURE
};
