/**
 * playerRenownService — 玩家行为自动闻名（N-4 生产侧·TD-20261014-PLAYRENOWN·雷 2026-10-14 定音四门）
 *
 * ★★触发面勘误（雷 2026-10-14·哲学边界）：本服务**不被 settings 调用**。
 *   首版误把 `PUT /:id/leader`（settings 势力面板）当触发面——那是**作者编辑书籍设定**的面，
 *   存档珠落的是"这个档的世界里发生的事"，作者改书不是事件（会典 90 §五之二：作者面 ≠ 事件面）。
 *   **正确触发面 = 游戏内接任**（玩法路径·候雷另辟写口）；本服务是那个写口落成后的唯一入口。
 *
 * ★红线（雷定音原话）：「不要写死规则，后续可能会增加新的闻名事件判据」——
 *   判据 = `RENOWN_AUTO_RULES` **注册表**（数组可追加·新增闻名判据 = 加一条规则对象，
 *   **不改本服务的触发面、不改消费面**）。规则对象 = { id, label, match(ctx), beadOf(ctx) }。
 *
 * v1 判据（雷定音 Q-1）：**S-1 玩家接任势力首领**（`PUT /:id/leader` 唯一写口·结构之爻最纯）。
 *   S-2（玩家涉事事件主角）/S-3（公开竞技大功德）候雷后扩——扩时只在 RENOWN_AUTO_RULES 加条目。
 *
 * 珠形（Q-2/Q-3 定音）：落 `faction` 势力珠（「某势力换了首领」是势力史的一笔·非玩家个人珠串）；
 *   `source='renown_auto'`（自动源与作者钦定分流·可溯源；消费侧 getPlayerRenown 只认 renown 珠含 UC ⇒ **零改动**）；
 *   `renown: true` · `eventActorIds=[UC]`（ACTORS 批的"谁在场"结构）· `metadata.ruleId`（判据溯源·幂等键组成）。
 *
 * 幂等（v1）：同档（saveId）同势力同玩家同 ruleId ⇒ **一次**（复任语义候雷·登记）。
 * 写面：接任是 gameId 级事件 ⇒ **该游戏全部未删档各落一颗**（照 ensureFactionFrameworkBeadsForAllSaves 先例族）；
 *   传播交给 N-3（各档各自按 sceneId=总坛算到达——北寒当天·中原月后）。
 * 探针：`N4-玩家闻名`（与乙闸同族·用名非 ID·档尾 6 位·失败静默）。
 */
'use strict';

const Logger = require('../utils/logger');

/** 首领称号取法（谱系首行=最尊·无谱系 ⇒ '宗主' 兜底——用名非 ID） */
function leaderTitleOf(faction) {
  const roles = faction?.memberRoles;
  return (Array.isArray(roles) && roles.length && (roles[0].name || roles[0].title)) || '宗主';
}

/**
 * ★闻名判据注册表（★不写死·新增判据只追加条目——雷 2026-10-14 红线）。
 * 每条规则：
 *   id     — 判据唯一名（幂等键/溯源用）；
 *   label  — 人类可读名（日志/探针）；
 *   match(ctx)      — 本次写口上下文是否命中本判据；
 *   beadOf(ctx, saveCtx) — 生成该档珠形（summary/spacetime 等由 saveCtx 决定）。
 */
const RENOWN_AUTO_RULES = [
  {
    id: 'player-becomes-faction-leader',
    label: '玩家接任势力首领',
    match: ({ leaderKind }) => leaderKind === 'playerCharacter',
    beadOf: ({ faction, leaderDoc }, { saveId, spacetime }) => ({
      saveId,
      ownerType: 'faction',
      ownerId: String(faction._id),
      summary: `${leaderDoc.name || leaderDoc.characterName || '玩家'}接任${faction.name}${leaderTitleOf(faction)}`,
      // ★TD-20261018-EVENTSCENE（①a·W7）：接任仪式的发生地 = 势力总坛（头注 :22 设计预约落地）——
      //   条件展开：**有总坛才带**·空不带（空值不落键·qianlong.test.js:422 八键零容忍同族口径）；
      //   传播交给 N-3（各档按 spacetime.sceneId=总坛算到达——北寒当天·中原月后）
      spacetime: (spacetime && faction.headquarters)
        ? { ...spacetime, sceneId: String(faction.headquarters) }
        : spacetime,
      layerType: 'day',
      eventActorIds: [String(leaderDoc._id)],
      targetCharIds: [String(leaderDoc._id)]
    })
  }
];

/**
 * 规则触发唯一入口（写口共调·异步不阻塞——调用方 .catch 记账即可）
 * @param {Object} p
 * @param {String} p.gameId
 * @param {Object} p.faction - 接任后的势力文档（含 _id/name/headquarters/memberRoles）
 * @param {Object} p.leaderDoc - 新首领文档（Character 或 UserCharacter）
 * @param {String} p.leaderKind - 'character' | 'playerCharacter'
 * @param {Object} [p.gameTime] - 缺省逐档自取 worldState.gameTime
 * @returns {Promise<{written:number, skipped:number, rules:string[]}>}
 */
async function fireRenownRules({ gameId, faction, leaderDoc, leaderKind, gameTime } = {}) {
  const out = { written: 0, skipped: 0, rules: [] };
  try {
    if (!gameId || !faction?._id || !leaderDoc?._id) return out;
    const matched = RENOWN_AUTO_RULES.filter(r => {
      try { return r.match({ gameId, faction, leaderDoc, leaderKind, gameTime }); }
      catch (_) { return false; }
    });
    if (!matched.length) return out;
    const models = require('../models');
    const ChronicleService = require('./chronicleService');
    const saves = await models.UserSave.find({ gameId, isDeleted: { $ne: true } })
      .select('_id data.worldState.gameTime').lean();
    for (const rule of matched) {
      out.rules.push(rule.id);
      for (const s of saves) {
        const saveId = String(s._id);
        // 幂等：同档同势力同玩家同 ruleId ⇒ 一次（复任语义候雷·v1 登记）
        const dup = await models.ChronicleV2.findOne({
          gameId, saveId, ownerType: 'faction', ownerId: String(faction._id),
          source: 'renown_auto', 'metadata.ruleId': rule.id, eventActorIds: String(leaderDoc._id)
        }).select('_id').lean();
        if (dup) { out.skipped++; continue; }
        const gt = gameTime || s?.data?.worldState?.gameTime || null;
        const spacetime = gt && Number.isFinite(Number(gt.year))
          ? { origin: 1, epoch: 1, cycle: 1, era: 1, year: Number(gt.year), month: gt.month || 1, day: gt.day || 1, hour: gt.hour ?? 0 }
          : undefined;
        const bead = rule.beadOf({ faction, leaderDoc, gameId, gameTime: gt }, { saveId, spacetime });
        await ChronicleService.record({
          gameId,
          saveId: bead.saveId,
          ownerType: bead.ownerType,
          ownerId: bead.ownerId,
          layerType: bead.layerType || 'day',
          spacetime: bead.spacetime,
          summary: bead.summary,
          eventType: 'yaobian',
          source: 'renown_auto',
          renown: true,
          eventActorIds: bead.eventActorIds,
          targetCharIds: bead.targetCharIds,
          metadata: { ruleId: rule.id }
        });
        out.written++;
        try {
          const { probe } = require('../utils/probeLogger');
          probe('N4-玩家闻名', `${bead.summary}（源=自动·${rule.label}·档…${saveId.slice(-6)}）`);
        } catch (_) { /* 埋点静默 */ }
      }
    }
  } catch (e) {
    Logger.warn('[PlayerRenown] 自动闻名落珠失败（降级不阻塞）:', e.message);
  }
  return out;
}

module.exports = { RENOWN_AUTO_RULES, fireRenownRules };
