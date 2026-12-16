/**
 * ScheduleWritebackService — 日程局部写入服务
 *
 * 职责：对 CharacterSchedule 进行安全的局部增量更新，避免覆盖整张日程。
 *       写操作失败时显式抛错，由调用方（路由/事件回写）捕获并处理。
 */

const Logger = require('../utils/logger');
const { CharacterSchedule } = require('../models');

class ScheduleWritebackService {
  /**
   * 查找或创建角色日程文档
   */
  static async _findOrCreateSchedule({ gameId, saveId, characterId, characterName }) {
    const query = { characterId, gameId, saveId: saveId || null };
    let schedule = await CharacterSchedule.findOne(query);
    if (!schedule) {
      schedule = await CharacterSchedule.create({
        ...query,
        characterName: characterName || '',
        baseSchedule: new Map(),
        specialSchedules: [],
        creatorLocks: [],
        relationshipModifiers: new Map()
      });
    }
    return schedule;
  }

  /**
   * 追加特殊日程（按 scheduleId 去重）
   */
  static async addSpecialSchedule({ gameId, saveId, characterId, schedule }) {
    try {
      const scheduleDoc = await this._findOrCreateSchedule({ gameId, saveId, characterId });
      if (!scheduleDoc) return null;

      const existing = scheduleDoc.specialSchedules.some(s => s.scheduleId === schedule.scheduleId);
      if (existing) {
        Logger.debug(`[ScheduleWritebackService] specialSchedule ${schedule.scheduleId} 已存在，跳过追加`);
        return scheduleDoc;
      }

      scheduleDoc.specialSchedules.push(schedule);
      await scheduleDoc.save();
      return scheduleDoc;
    } catch (error) {
      Logger.error('[ScheduleWritebackService] 追加 specialSchedule 失败:', error.message);
      throw error;
    }
  }

  /**
   * ★★决断日程「upsert」（MASTER-20260920-DECISION · **P2**）
   *   与 `addSpecialSchedule` 的区别：**同 `scheduleId` 时更新而非跳过**（决断会随新的变而改内容）。
   *   ★单写口纪律（判例㉑）：本方法仍走 `_findOrCreateSchedule`，**不新造第二条写链**。
   * @param {Object} p
   * @param {Object} p.schedule - { scheduleId, name, condition, override(Map|Object), priority, originYaoChange }
   * @returns {Promise<{doc:Object, mode:'created'|'updated'}>}
   */
  static async upsertDecisionSchedule({ gameId, saveId, characterId, characterName, schedule }) {
    const scheduleDoc = await this._findOrCreateSchedule({ gameId, saveId, characterId, characterName });
    if (!scheduleDoc) return { doc: null, mode: 'none' };

    const idx = scheduleDoc.specialSchedules.findIndex(s => s.scheduleId === schedule.scheduleId);
    if (idx >= 0) {
      const cur = scheduleDoc.specialSchedules[idx];
      cur.name = schedule.name || cur.name;
      cur.condition = schedule.condition || cur.condition;
      cur.override = schedule.override || cur.override;
      cur.priority = (schedule.priority === undefined || schedule.priority === null) ? cur.priority : schedule.priority;
      if (schedule.originYaoChange) cur.originYaoChange = schedule.originYaoChange;
      // ★★S7B P3 返工①（小天道·2026-11-24）：**同 scheduleId 被重新改写 ⇒ 清失效标记**。
      //   不清理的后果（P3 实测）：撤回打过 `revokedAtChen` 后，同一 `scheduleId` 再 upsert 改写，
      //   读侧仍当它失效 ⇒ 该条**永久死**；而"无珠复核路"的派生键（`dec_nobead_<level>_<yao>`）
      //   是**跨日复用**的（9856 库实见）⇒ 一次被打失效即永久跳过。
      //   ⇒ 语义：**ins 即"她重新决定了这件事"**，失效标记作废（null = 未失效·与读侧口径一致）。
      cur.revokedAtChen = null;
      cur.revokedByBeadId = null;
      await scheduleDoc.save();
      return { doc: scheduleDoc, mode: 'updated' };
    }

    scheduleDoc.specialSchedules.push(schedule);
    await scheduleDoc.save();
    return { doc: scheduleDoc, mode: 'created' };
  }

  /**
   * ★★T1 变卦层：落「**当前本卦**」（`TD-20260924-T1` 乙案 · 雷 2026-09-24「可以按乙方案执行」）
   *
   * 语义（`元册33 §3.2`）：**之卦转正，成为新的本卦** —— 本方法落的就是"转正"这一刻。
   *   · **单写口**（判例㉑）：仍走 `_findOrCreateSchedule`，不新造第二条写链；
   *   · ★**supersede + 归档**（红线 4「每次转正/回归必须留账」）：旧本卦**不抹**，
   *     原样推进 `hexagramHistory` 并补三键（`regressedAt`/`regressedAtDay`/`regressReason`）
   *     ⇒ "本卦之变"本身就是一串**可回溯的**账（而不是"现在只有最新那一卦"）。
   *   · ★**单档**：`currentHexagram` 是**单档字段**（不是数组）⇒ "至多一条本卦"由**结构**保证，
   *     不靠人肉不变量（这是 T1 取"独立字段"而非"复用 specialSchedules"的第三条理由）。
   * @param {Object} p
   * @param {Object} p.hexagram - { scheduleId, name, since, sinceDay, override(Map|Object), originYaoChange, regression? }
   * @param {String} [p.regressReason] - 旧本卦的归档原因（默认 `superseded-by:<新 scheduleId>`）
   * @returns {Promise<{mode:'created'|'updated'|'none', archived:Boolean, prevScheduleId:String, sameId:Boolean, removedDec:Number}>}
   */
  static async setCurrentHexagram({ gameId, saveId, characterId, characterName, hexagram, regressReason } = {}) {
    await this._findOrCreateSchedule({ gameId, saveId, characterId, characterName });
    const base = { characterId, gameId, saveId: saveId || null };

    // ★★**乐观并发（CAS）**（2026-09-24 · P3 反核 P3 所迫）：
    //   ── 病（反核实测）：本方法原为"读 → 改 → `save()`"，而下这条命令的
    //      `decisionAutoWire` 是 **fire-and-forget（单次 AI 判定 11~47s）** ⇒ **两次变可重叠**
    //      ⇒ ①并发转正会**丢归档**（8 路并发实测：**7 个本卦零归档消失** ⇒ **违红线 4**）
    //        ②`save()` 的 `__v` 校验会抛 `VersionError`（从 `regressCurrentHexagram` 逃逸并留半写态）。
    //   ── 修：把"读-改-写"换成 **带比较令牌的原子更新** —— 令牌 = `updatedAt`
    //      （`timestamps: true` 已有·比 `__v` 更直观）：
    //      过滤条件里带上"我读到的那一版"，**期间有人动过 ⇒ 匹配不到 ⇒ 重读重试**（不覆盖别人的账）。
    //      ★为什么不用聚合管道一次算完：归档内容取决于**读到的那一版**，CAS 已保证它没变。
    //   ── ★重试耗尽 ⇒ **响亮失败**（返回 `mode:'conflict'` + 探针），**不许静默丢账**。
    for (let attempt = 0; attempt < 6; attempt++) {
      // ★重试间隔（0/4/8…ms 抖动）：并发窗口极短 ⇒ 让重试真的有机会赢，而不是原地空转
      if (attempt > 0) await new Promise((r) => setTimeout(r, 4 * attempt + Math.floor(Math.random() * 5)));
      const cur = await CharacterSchedule.findOne(base)
        .select('currentHexagram hexagramHistory specialSchedules updatedAt').lean();
      if (!cur) return { mode: 'none', archived: false, prevScheduleId: '', sameId: false, removedDec: 0, attempts: attempt + 1 };

      const prev = cur.currentHexagram || null;
      const prevId = String(prev?.scheduleId || '');
      const sameId = !!prevId && prevId === String(hexagram?.scheduleId || '');
      const prevBead = String(prev?.originYaoChange?.beadId || prev?.originYaoChange?.triggerBeadId || '');

      const update = { $set: { currentHexagram: hexagram } };
      const archived = !!(prevId && !sameId);
      if (archived) {
        // ★先归档再覆盖（同一次更新里 ⇒ 原子·不存在"覆盖了但没归档"的中间态）
        update.$push = {
          hexagramHistory: {
            ...prev,
            regressedAt: new Date(),
            regressedAtDay: (typeof hexagram?.sinceDay === 'number' && Number.isFinite(hexagram.sinceDay))
              ? hexagram.sinceDay : undefined,
            regressReason: regressReason || `superseded-by:${hexagram?.scheduleId || '-'}`
          }
        };
        // ★成对不变量：旧本卦那条 `dec_<旧珠>` 与之同生同灭（见 `clearCurrentHexagram` 的同段注）
        if (prevBead) update.$pull = { specialSchedules: { scheduleId: `dec_${prevBead}` } };
      }

      const res = await CharacterSchedule.findOneAndUpdate(
        { ...base, updatedAt: cur.updatedAt },          // ★CAS：期间有人写过 ⇒ 匹配不到
        update,
        { new: true }
      ).lean();

      if (res) {
        // ★`removedDec` **按前后账实算**（不许"有 beadId 就报 1"—— 那条可能已被别人撤过）
        const preLen = (cur.specialSchedules || []).length;
        const postLen = (res.specialSchedules || []).length;
        return {
          mode: sameId ? 'updated' : (prevId ? 'updated' : 'created'),
          archived, prevScheduleId: prevId, sameId,
          removedDec: Math.max(0, preLen - postLen),
          attempts: attempt + 1
        };
      }
      // ★令牌失配 ⇒ 有人并发写过 ⇒ 重读重试（**不覆盖**别人的账）
    }
    this._probeConflict('变卦-转正冲突', `角色=${characterName || characterId} 新档=${hexagram?.scheduleId || '-'} ⇒ CAS 重试耗尽（★未写入·防丢账）`);
    return { mode: 'conflict', archived: false, prevScheduleId: '', sameId: false, removedDec: 0, attempts: 6 };
  }

  /** ★并发冲突留痕（不许静默）：探针失败也不许影响主链 */
  static _probeConflict(tag, msg) {
    try {
      const { probe } = require('../utils/probeLogger');
      if (typeof probe === 'function') probe(tag, msg);
    } catch (_) { /* 埋点不许成为故障源 */ }
  }

  /**
   * ★★T1 变卦层：**撤去当前本卦**（= 回归本卦·`元册33 §五`「回归为常」）
   *
   *   · 旧本卦**归档**进 `hexagramHistory`（补 `regressedAt`/`regressReason`）⇒ **留账**；
   *   · `currentHexagram` 置空 ⇒ 读侧下一层（关系动态/底稿）接管；
   * ★**只撤层，不动 `baseSchedule`**（模板初值永不被经历改写 —— 乙案的全部理由）。
   * @param {String} [p.expectedScheduleId] - ★★**撤层令牌**（2026-09-24 · P3 反核 P1 所迫）：
   *   调用方**判到期时看到的那一版的 `scheduleId`**。读到的不一致 ⇒ **拒绝撤**（返回 `reason:'非目标（已换卦）'`）。
   *   ── 为什么必须有它（反核在测试库**实测复现**）：本方法原为"**读到什么撤什么**"，
   *      而 `currentHexagramRegressor` 是"**先判到期（读一次）→ 再撤（又一次读）**" ⇒
   *      两次读之间若**并发转正落了一条新本卦**（`decisionAutoWire` 是 fire-and-forget·实测 11~47s），
   *      就会把**刚转正、远未到期的新卦连人带账撤掉**（`currentHexagram` 空 + `hexagramHistory` 多一条
   *      **假回归账** + 那条 `dec_` 行被同撤）⇒ 玩家侧"她变成了什么样的人"**当场消失且无法与"从未发生"分辨**。
   *   ── ★修法口径：**判据读到的那一条就是唯一可撤的那一条**（"判到期旧卦"与"真撤的"必须是同一条）；
   *      不匹配 ⇒ **不撤**（那一版已经被新的一次转正取代 ⇒ 新卦未到期 ⇒ 判据本就不成立）。
   *      ★**不是**"重读后照撤" —— CAS 重试重读时必须**重新判到期**，而本守卫保证重试也不会误撤。
   * @returns {Promise<{cleared:Boolean, beadId:String, scheduleId:String, removedDec:Number, reason?:String}>}
   */
  static async clearCurrentHexagram({ gameId, saveId, characterId, reason = '', atDay, expectedScheduleId = '' } = {}) {
    const base = { characterId, gameId, saveId: saveId || null };

    // ★同 `setCurrentHexagram`：**乐观并发（CAS·令牌 = `updatedAt`）+ 重试**（P3 反核 P3）。
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 4 * attempt + Math.floor(Math.random() * 5)));
      const cur = await CharacterSchedule.findOne(base)
        .select('currentHexagram specialSchedules updatedAt').lean();
      if (!cur || !cur.currentHexagram) {
        return { cleared: false, beadId: '', scheduleId: '', removedDec: 0, attempts: attempt + 1, reason: '无当前本卦' };
      }
      const prev = cur.currentHexagram;
      // ★★撤层令牌（P3 反核 P1）：**判到期的那一条 == 可撤的那一条**；不一致 ⇒ 不撤（见方法头注）
      if (expectedScheduleId && String(prev?.scheduleId || '') !== String(expectedScheduleId)) {
        return {
          cleared: false, beadId: '', scheduleId: String(prev?.scheduleId || ''), removedDec: 0,
          attempts: attempt + 1, reason: '非目标（已换卦）'
        };
      }
      const beadId = String(prev?.originYaoChange?.beadId || prev?.originYaoChange?.triggerBeadId || '');
      const scheduleId = String(prev?.scheduleId || '');

      const update = {
        // ★单档置空用 `$unset`（反核已实测：真清——回读 `keyPresent:false`）
        $unset: { currentHexagram: '' },
        // ★★**成对撤销**：转正时**同一依据珠写了两处**（本卦＝生效体 / 之卦＝来路账·`dec_<beadId>`）
        //   ⇒ 回归也必须**同撤两处**，否则那条件卦条目仍可能命中 ⇒ 读侧"回落底稿"落空（锚 T1-d 钉这条）。
        //   ★与归档 `$push` 在**同一次原子更新**里 ⇒ 一个写口（判例㉑）、无中间态、无并发丢账。
        $push: {
          hexagramHistory: {
            ...prev,
            regressedAt: new Date(),
            regressedAtDay: (typeof atDay === 'number' && Number.isFinite(atDay)) ? atDay : undefined,
            regressReason: reason || 'regress'
          }
        }
      };
      if (beadId) update.$pull = { specialSchedules: { scheduleId: `dec_${beadId}` } };

      const res = await CharacterSchedule.findOneAndUpdate(
        { ...base, updatedAt: cur.updatedAt },        // ★CAS
        update,
        { new: true }
      ).lean();
      if (res) {
        // ★`removedDec` **按前后账实算**（不许"有 beadId 就报 1"）
        const preLen = (cur.specialSchedules || []).length;
        const postLen = (res.specialSchedules || []).length;
        return { cleared: true, beadId, scheduleId, removedDec: Math.max(0, preLen - postLen), attempts: attempt + 1 };
      }
      // ★令牌失配 ⇒ 重读重试
    }
    this._probeConflict('变卦-回归冲突', `角色=${characterId} ⇒ CAS 重试耗尽（★未撤层·防半写/丢账）`);
    return { cleared: false, beadId: '', scheduleId: '', removedDec: 0, attempts: 6, conflict: true };
  }

  /**
   * ★★S7B R1（`TD-20261124-NPCTRAVEL-S7B`）：**撤回同批给该条决断覆写打失效**
   *
   *   病（9856 实测）：位移撤回只改写位移容器，而那条把位置钉在原目标的 `specialSchedules` 覆写
   *   （`originDecision.scheduleId` 指向的 `dec_<beadId>`）**仍然生效** ⇒ 位移一解除就读侧弹回原目标。
   *
   *   · **只打该条**（红线 3）：filter 带 `specialSchedules.scheduleId === scheduleId` + 位置操作符 `$`
   *     ⇒ 不动同数组其它条目、**不批量清**；
   *   · **不删条目**（删了会破坏 `decisionAutoWire` 的"同珠已落档 ⇒ 跳过"幂等判据）；
   *   · 打失效 = 写两键 `revokedAtChen`/`revokedByBeadId`，读侧 `findSpecialSchedule` 跳过已失效条目；
   *   · ★字段**必须先在模型里声明**（`models/characterSchedule.js`）——`specialSchedules` 是 strict 子档，
   *     未声明字段会被 mongoose **静默剥掉**（本项目 ③-strict 剥皮家族）。
   * @param {Object} p
   * @param {String} p.gameId · p.saveId · p.characterId · p.scheduleId（= 被撤那次决断的 scheduleId）
   * @param {Number} [p.atChen] - 撤回发生的辰（与 `characterStates[].effectiveChen` 同轴）
   * @param {String} [p.byBeadId] - 撤回依据珠（= 让她改主意的这颗）
   * @returns {Promise<{revoked:Boolean, reason:String}>} reason 空串 = 已打；`not-found`/`no-schedule-id`/`unchanged`
   */
  static async revokeDecisionOverride({ gameId, saveId, characterId, scheduleId, atChen, byBeadId } = {}) {
    const sid = String(scheduleId || '');
    if (!sid) return { revoked: false, reason: 'no-schedule-id' };   // 无来路（旧档 originDecision 缺键）⇒ 无从打
    // ★★S7B P3 返工②：**缺辰不许写 `null` 并回 true** —— 读侧把 `null` 当"未失效"（口径相反），
    //   写 null 等于"打了个假失效"（P3 实测：返回 revoked:true 但读侧照常命中）。
    if (atChen == null || !Number.isFinite(Number(atChen))) {
      return { revoked: false, reason: 'no-chen' };
    }
    const at = Number(atChen);
    const res = await CharacterSchedule.updateOne(
      { characterId, gameId, saveId: saveId || null, specialSchedules: { $elemMatch: { scheduleId: sid } } },
      { $set: {
        'specialSchedules.$.revokedAtChen': at,
        'specialSchedules.$.revokedByBeadId': String(byBeadId || '')
      } }
    );
    const matched = Number(res && (res.matchedCount != null ? res.matchedCount : res.n)) || 0;
    const modified = Number(res && (res.modifiedCount != null ? res.modifiedCount : res.nModified)) || 0;
    if (!matched) return { revoked: false, reason: 'not-found' };
    // ★已打过同一标记 ⇒ modified=0（不是"没找到"）——两者必须可分辨
    return { revoked: modified > 0, reason: modified > 0 ? '' : 'unchanged' };
  }

  /**
   * 设置/更新关系动态覆盖
   */
  static async setRelationshipModifier({ gameId, saveId, characterId, modifierType, threshold, modifier }) {
    try {
      const scheduleDoc = await this._findOrCreateSchedule({ gameId, saveId, characterId });
      if (!scheduleDoc) return null;

      const modifierMap = new Map();
      if (modifier && typeof modifier === 'object') {
        for (const [key, value] of Object.entries(modifier)) {
          modifierMap.set(key, value);
        }
      }

      scheduleDoc.relationshipModifiers.set(modifierType, {
        threshold,
        modifier: modifierMap
      });
      scheduleDoc.markModified('relationshipModifiers');
      await scheduleDoc.save();
      return scheduleDoc;
    } catch (error) {
      Logger.error('[ScheduleWritebackService] 设置 relationshipModifier 失败:', error.message);
      throw error;
    }
  }

  /**
   * 移除特殊日程
   */
  static async removeSpecialSchedule(gameId, saveId, characterId, scheduleId) {
    try {
      const query = { characterId, gameId, saveId: saveId || null };
      const scheduleDoc = await CharacterSchedule.findOne(query);
      if (!scheduleDoc) return null;

      scheduleDoc.specialSchedules = scheduleDoc.specialSchedules.filter(s => s.scheduleId !== scheduleId);
      await scheduleDoc.save();
      return scheduleDoc;
    } catch (error) {
      Logger.error('[ScheduleWritebackService] 移除 specialSchedule 失败:', error.message);
      throw error;
    }
  }

  /**
   * 移除关系动态覆盖
   */
  static async removeRelationshipModifier(gameId, saveId, characterId, modifierType) {
    try {
      const query = { characterId, gameId, saveId: saveId || null };
      const scheduleDoc = await CharacterSchedule.findOne(query);
      if (!scheduleDoc) return null;

      if (scheduleDoc.relationshipModifiers.has(modifierType)) {
        scheduleDoc.relationshipModifiers.delete(modifierType);
        scheduleDoc.markModified('relationshipModifiers');
        await scheduleDoc.save();
      }
      return scheduleDoc;
    } catch (error) {
      Logger.error('[ScheduleWritebackService] 移除 relationshipModifier 失败:', error.message);
      throw error;
    }
  }
}

module.exports = ScheduleWritebackService;
