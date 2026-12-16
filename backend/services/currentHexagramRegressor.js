/**
 * currentHexagramRegressor —— 「当前本卦」的**到时回归执行者**（★★ T1-2 · 2026-09-24）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 它补的是「迁」的最后一条腿（`TD-20260924-T1 §三` 的"回归"）：
 *
 *   · **读侧**（`scheduleService.findCurrentHexagram`）已能"到期即不生效" ——
 *     ★但那只是**她眼里已经回来了**，库里那条本卦档**还在**（读口是纯读口·**不许懒写**）。
 *   · **写口**（`decisionScheduleWriter.regressCurrentHexagram`）已能"撤层 + 归档留账 + 同撤之卦行" ——
 *     ★但**本批之前没有任何调用方**（探针 `变卦-到期未撤` 因此永不触发 = "登记 ≠ 消险"）。
 *   ⇒ 本模块就是**那个调用方**：在**决断点**（日复核）扫一次，到期就撤，并留痕。
 *
 * ── 三条纪律 ────────────────────────────────────────────────────────────────
 *   ① ★**判据唯一实现**：用 `ScheduleService.regressionVerdict`（与读侧**同一份**判据）——
 *      绝不在本模块重写"什么算到期"（`会典85 形态①`：两处实现未必错，两处入参不一致必然错）。
 *   ② ★**撤层只走写口**：`decisionScheduleWriter.regressCurrentHexagram`（判例㉑ 单写口）；
 *      本模块**不碰库**（除只读一次档 + 必要时反查 gameId）。
 *   ③ ★**非阻塞 + 留痕**：调用方是日复核主链 ⇒ 任何失败都不许影响主链（一律 `try/catch` + `warn`）。
 *
 * ── 为什么"日复核"是对的决断点（`元册33 §一/§四-③`）────────────────────────────
 *   「事件了结**或时限一至**，自动回归本卦」+「回归有**衰减计时**」——
 *   日复核是**既有的一天一次决断点**（`applyDayReview`），"时限一至"在这里判最自然。
 *   ★**事件了结**那一路**未接**（本批连 `untilEventId` 记法都没有：只声明读侧**真会兑现**的两条条件，
 *     不占位未实现的键 —— 见 `models/characterSchedule.js` 的 `regression` 注）。
 * ═══════════════════════════════════════════════════════════════════════════
 */

'use strict';

const Logger = require('../utils/logger');

function _probe(tag, msg) {
  try {
    const { probe } = require('../utils/probeLogger');
    if (typeof probe === 'function') probe(tag, msg);
  } catch (_) { /* 埋点不许成为故障源 */ }
}

class CurrentHexagramRegressor {
  /**
   * 扫一个角色的「当前本卦」，到期则撤层（并归档）。
   *
   * @param {Object} p
   * @param {String} p.saveId · p.characterId
   * @param {Object} [p.gameTime] - 游戏时刻（`{year,month,day,hour}`）；★缺 ⇒ `nowDay=null` ⇒ **不判到日**
   * @param {String} [p.nowChenKey] - `年-月-日-辰`（缺 ⇒ 若给了 gameTime 则**现拼**）
   * @param {String} [p.gameId] - 不给 ⇒ 按 `saveId` **反查**（与 `decisionAutoWire` 同一手法：不猜）
   * @param {String} [p.reason] - 写进归档账的原因
   * @returns {Promise<{acted:Boolean, regressed:Boolean, reason:String}>}
   *   `acted=false` ⇒ 无本卦（本模块什么也没做，**不打针**，免得日志噪声）
   */
  static async scanAndRegress({ saveId, characterId, gameTime = null, nowChenKey = '', gameId = '', reason = '' } = {}) {
    try {
      if (!saveId || !characterId) return { acted: false, regressed: false, reason: '缺 saveId/characterId' };

      const { CharacterSchedule, UserSave } = require('../models');
      // ★gameId 反查（不猜）：与 `decisionAutoWire._run` 同一手法
      // ★★并把**存档的游戏时刻**一并取出（P3 反核挂账③）：回归判据的**钟**必须是"**今**"——
      //   而调用方给的 `gameTime` 在日/月复核路上来自**珠子的 `spacetime`**
      //   （`yaoReviewChain` 传的是 `charBeads[0]?.spacetime`），**与存档 `worldState.gameTime` 不是同一个钟**
      //   （月/年复核尤其：那是**那批日珠的时刻**，可能早于今 ⇒ 判据会**偏晚**）。
      //   ⇒ 口径：**存档时刻优先**，调用方的 `gameTime` 作兜底（无存档时刻时仍可判）。
      let sv = null;
      if (!gameId || true) {
        sv = await UserSave.findById(saveId).select('gameId data.worldState.gameTime').lean();
      }
      let gid = gameId || sv?.gameId || '';
      if (!gid) return { acted: false, regressed: false, reason: '取不到 gameId' };
      const saveGameTime = sv?.data?.worldState?.gameTime || null;
      const gtForJudge = saveGameTime || gameTime || null;

      const doc = await CharacterSchedule.findOne({ characterId: String(characterId), gameId: gid, saveId })
        .select('currentHexagram').lean();
      const hex = doc?.currentHexagram || null;
      // ★无本卦 ⇒ **静默**（日复核每天每角色都跑；"没本卦"是最常见态 ⇒ 不打针）
      if (!hex) return { acted: false, regressed: false, reason: '无当前本卦' };

      // ★判据唯一实现（与读侧同一份）
      const ScheduleService = require('./scheduleService');
      let chenKey = String(nowChenKey || '');
      if (!chenKey && gtForJudge && gtForJudge.year != null) {
        chenKey = `${gtForJudge.year}-${gtForJudge.month}-${gtForJudge.day}-${gtForJudge.hour}`;
      }
      const verdict = ScheduleService.regressionVerdict(hex, { gameTime: gtForJudge, nowChenKey: chenKey });
      if (!verdict.regressed) {
        // ★有本卦但未到期 ⇒ **留一行**（使"闸跑了但没到"与"闸根本没跑"可分辨）
        _probe('变卦-未到回归期', `角色=${characterId} 本卦=${hex.scheduleId || '-'} `
          + `回归记法=${JSON.stringify(hex.regression || {})} 今辰=${chenKey || '-'} 钟=${saveGameTime ? '存档' : (gameTime ? '调用方' : '无')} ⇒ 仍在效`);
        return { acted: true, regressed: false, reason: '未到回归期' };
      }

      // ★撤层：**唯一写口**（归档 + 同撤之卦行）
      // ★★并带上**撤层令牌**（P3 反核 P1）：判到期的那一版 = 唯一可撤的那一版；
      //   若判完到撤之间并发转正换了卦 ⇒ 写口**拒绝撤**（否则会把刚转正的新卦连人带账撤掉）。
      const Writer = require('./decisionScheduleWriter');
      const r = await Writer.regressCurrentHexagram({
        gameId: gid, saveId, characterId,
        reason: reason || `到时回归（${verdict.reason}）`,
        expectedScheduleId: hex.scheduleId || ''
      });
      _probe('变卦-到时回归', `角色=${characterId} 条件=${verdict.reason} ⇒ 撤层=${r.regressed ? '是' : '否'} `
        + `原本卦=${r.scheduleId || '-'} 归档账已写=${r.regressed ? '是' : '否'} 同撤之卦行=${r.removedDec}`);
      return { acted: true, regressed: !!r.regressed, reason: verdict.reason };
    } catch (e) {
      // ★非阻塞纪律：日复核主链不许被本模块拖死；但**必须留痕**（不许静默）
      Logger.warn(`[CurrentHexagramRegressor] 到时回归扫描失败（非阻塞）: ${e.message}`);
      _probe('变卦-到时回归失败', `角色=${characterId || '-'} 因=${e.message}`);
      return { acted: false, regressed: false, reason: `失败:${e.message}` };
    }
  }
}

module.exports = CurrentHexagramRegressor;
