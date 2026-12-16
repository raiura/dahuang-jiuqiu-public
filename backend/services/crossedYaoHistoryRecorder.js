/**
 * crossedYaoHistoryRecorder —— ★★「跨临界 ⇒ 追加 `yaoHistory`」的**辰级路单权威**
 *
 * ★★**口径收窄（2026-09-23 · P3 反核 P1-4 · 本批同步）**：旧头注自称"**唯一实现**"——**收回**。
 *   全仓 `recordYaoChange` 的**生产调用方恰 2 处**：① 本 helper（**辰级路单权威**＝辰凝/封珠路）
 *   ② `saveStateService.applyDayReview` 内联的**同语义块**（`:448`·`level` 取 `day`/`month`）。
 *   ⇒ ★**只说「辰级路单权威」，不说"全仓一处"**；②那处**已登记**（本批不并）。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 缘起：`TD-20260923-MAINLINE-A` **第3步**（①三写者收口 · P0 裁定取 (i)）
 *
 * ── 它治的是什么病（逐条可核）──────────────────────────────────────────────
 *   「同一语义、多处实现」（`会典 85` 形态①）在 `yaoHistory` 这一处曾有**三份**：
 *     ① `dialogueBeadService._applyYaoVerdictDrift`（辰凝/封珠路·**先漂移后按 `crossed` 写**）
 *     ② `saveStateService.applyDayReview`（日/月复核路·同①形态·**未收进本 helper**：其 `level`
 *        取 `day`/`month`、`trigger` 取 `condense`、且要回写显影 ⇒ 见其函数头注）
 *     ③ `yaoExperienceService`（A 门时代一把梭重函数·**无条件**先写一条 `yaoHistory`，再漂移）
 *   ⇒ ★③ 的语序与①②**相反**（先记账后判定）⇒ `saturated`（撞 0/1 边界）时 `yaoHistory` 里
 *     会留下一条**基线根本没动**的伪记录；且它**不写 `driftAmount`** ⇒ ★8 对账在该路恒偏。
 *
 * ── 本 helper 的契约（**纯写口·零读库**）────────────────────────────────────
 *   · 只在 `drift.applied && drift.crossed` 时被调用（★门槛**在调用方**判 —— 因为"该不该写"是
 *     `crossed` 的语义，而 `crossed` 的唯一出处是 `houtianStateEngine.applyDrift`）；
 *   · **不读库**：所需素材（基线前后 `lines`）全在 `drift` 返回值里（`prevBaselineLines` /
 *     `newBaselineLines`）⇒ 免二次读档（**不加宽并发窗口**·锁位表 §四-3 的注意项）；
 *   · 写的条目形状 = 真库既有形状（`会典 86 §一①`）：`fromHexagram/toHexagram/changedYao/
 *     trigger/beadId/direction/driftAmount/level`。
 *
 * ── ★纪律 ─────────────────────────────────────────────────────────────────
 *   · **`driftAmount` 必须记**（★8 物化视图对账：重放 = 累积写；缺它 ⇒ 重放退回 `DEFAULT_DELTA`）；
 *   · **`direction` 必须记实际生效方向**（反核 P0-②：重放不能靠"默认方向"推断）；
 *   · ★**低势/`saturated` 照记 `driftHistory`**（红线 2「不放宽账」）—— 本 helper **只管 yaoHistory**，
 *     调用方**先漂移**（漂移内含入账），因此"账不漏"由调用顺序天然保证。
 * ═══════════════════════════════════════════════════════════════════════════
 */

'use strict';

/**
 * ★跨临界 ⇒ 追加一条 `yaoHistory`（**辰级路单权威**·★非"全仓唯一实现"——见文件头"口径收窄"）
 *
 * @param {Object} p
 * @param {String} p.saveId · p.characterId
 * @param {Object} p.drift — `saveStateService.recordHoutianDrift` 的返回值（**必需**）
 *   `{ applied, crossed, prevBaselineLines, newBaselineLines, resolvedDirection, forceStrength }`
 * @param {String} p.congenitalName — 先天卦名（`prevBaselineLines` 为 null 时的兜底初值）
 * @param {Number[]|Number} p.changedYao — 动了哪几爻（0-based）
 * @param {String} [p.trigger='condense'] — 触发源（真库既有取值：`condense` / `dialogue` …）
 * @param {String} [p.beadId=''] — 来路锚（★正名·与 `yaoHistory` 同键名）
 * @param {String|undefined} [p.direction] — ★实际生效方向（缺 ⇒ 不写该键，不造空串）
 * @param {Number|undefined} [p.driftAmount] — ★AI 裁定的单次 Δ（缺 ⇒ 不写该键）
 * @param {String} [p.level='chen'] — 级别标注（辰级='chen'；日/月复核路见 `applyDayReview`）
 * @returns {Promise<Boolean>} 写了 ⇒ true；未跨临界 ⇒ false（**不算错**，是正常低势支）
 */
async function recordCrossedYaoHistory({
  saveId, characterId, drift, congenitalName,
  changedYao, trigger = 'condense', beadId = '',
  direction, driftAmount, level = 'chen'
} = {}) {
  // ★唯一门槛：`crossed`（`applied` 在 `crossed` 为真时必为真 —— `applyDrift` 的口径）
  if (!drift || !drift.crossed) return false;

  // ★★P-3b（2026-12-12 雷定音）：**background 档不参与爻变**（"不参与变化"）。
  //   放在 crossed 闸之后：不跨临界本来就不写，省一次查档。
  if (await require('./importanceTier').isBackground(characterId)) {
    try { require('../utils/probeLogger').probe('分层-跳过', `面=爻变 角色=${characterId} 级=${level} 档=background`); } catch (_) { /* 埋点静默 */ }
    return false;
  }

  const HoutianStateEngine = require('./houtianStateEngine');
  const SaveStateService = require('./saveStateService');

  // ★基线前后之 lines（引擎随返回值带出 ⇒ **本 helper 零读库**·免二次读档）
  const prevLines = drift.prevBaselineLines
    || HoutianStateEngine.createEmpty(congenitalName || '').manifestationBaseline.lines;
  const fromName = HoutianStateEngine.nameFromLines(prevLines) || congenitalName || '';
  const toName = HoutianStateEngine.nameFromLines(drift.newBaselineLines) || fromName;

  await SaveStateService.recordYaoChange(saveId, characterId, {
    fromHexagram: fromName,
    toHexagram: toName,
    changedYao: Array.isArray(changedYao) ? changedYao.map(Number) : [Number(changedYao)],
    trigger,
    beadId: beadId || '',
    // ★实际生效方向（反核 P0-②：重放透传·不再靠默认推断）；缺 ⇒ 不写（不造 undefined 键）
    ...(direction ? { direction } : {}),
    // ★8 对账：AI 裁定的单次 Δ（缺 ⇒ 不写；旧路曾整键缺失 ⇒ 重放退回 DEFAULT_DELTA）
    ...(typeof driftAmount === 'number' ? { driftAmount } : {}),
    level
  }, {
    skipAcquiredUpdate: true,   // ★7 闸：yaoHistory 实值记录，acquiredHexagram 消费面留重量档
    // ★第2步①：把"势"沿 `recordYaoChange → onYaoChange → applyDecision` 送进写侧
    //   （`originYaoChange.forceStrength`）。★走 options 侧道 ⇒ **不进 `yaoHistory` 条目**
    //   （该条目 schema 未声明 `forceStrength`，放进去只会被 strict 剥掉）。
    forceStrength: drift.forceStrength
  });

  return true;
}

module.exports = { recordCrossedYaoHistory };
