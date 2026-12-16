/**
 * 传音路由（`TD-20260922-RENDEZVOUS` §八/§九 · 雷 2026-09-22 定音「先把框架搭出来」）
 *
 * ★雷的口径：「我说的**信物**，其实就是类似**给个 QQ 号**的性质，像是**开个聊天窗口**。
 *   这部分可以学习**传统游戏的成熟做法**。后续一样可以借鉴**对话珠子的链路思路**。」
 * ⇒ 因此本路由就是**聊天窗口的后端面**：
 *   · `GET  /api/saves/:saveId/messages`            → 收件箱（★未到的**不返回**）+ **可传音的人**（=已互换传音号）
 *   · `POST /api/saves/:saveId/messages/read`       → 标记已读（幂等）
 *   · `POST /api/saves/:saveId/messages/send`       → 发传音（★作者/系统口·AI 接线后由决断链调用）
 *
 * ★纪律：**零业务逻辑**（只做参数校验与编排）· 唯一写口 = `services/messageBeadService`（判例㉑）。
 * ★本批**不做前端窗口**（下一步）；本路由先让"能不能收到一条传音"变成**可测**。
 */

'use strict';

const express = require('express');
const router = express.Router({ mergeParams: true });
const MessageService = require('../services/messageBeadService');
const Character = require('../models/character');
const { UserSave } = require('../models');
const Logger = require('../utils/logger');
// ★★写面守卫（2026-09-24 · `会典86 §十二-⑮` 同族治本）：本路由**读口免登录**（观外/观内都要能看），
//   ★**写口（read/send）必须登录 + 档主一致** —— 否则未鉴权者能给**别人的档**发/读传音。
const { guardSaveWrite } = require('../middleware/saveWriteGuard');

/** 取存档的游戏时间（收件箱的"到达门"判定要用它） */
async function _gameTimeOf(saveId) {
  try {
    const s = await UserSave.findById(saveId).select('data.worldState.gameTime gameId').lean();
    return { gameTime: s?.data?.worldState?.gameTime || null, gameId: s?.gameId || '' };
  } catch (_) { return { gameTime: null, gameId: '' }; }
}

/**
 * GET /api/saves/:saveId/messages
 * ★返回 `{ messages, contacts, gameTime, nowChen }`：`contacts` = **与她互换过传音号的人**（= 能给你传音的人）
 * ★`messages` 只含**已到**的（未到者不返回 —— 不撒谎）
 * ★★2026-10-08（`TD-20261008-VOICE-BEAD` B7）：增回 **`nowChen`**（当前**辰序数**）——
 *   前端要用它算「**她这话是几辰前说的**」（**时间洞**）。★**不在前端自己折算历法**：
 *   `chenIndex = round(toTotalYears(gt) × 4320)` 的权威在 `config/time-hierarchy` **一处**，
 *   前端再算一遍 = `会典 85` 形态①（同一语义两处实现）⇒ 由**后端唯一出处**给值。
 */
router.get('/:saveId/messages', async (req, res) => {
  try {
    const { saveId } = req.params;
    const { gameTime } = await _gameTimeOf(saveId);
    if (!gameTime) return res.status(400).json({ success: false, error: '存档无游戏时间（到达门无法判定）' });
    const messages = await MessageService.listInbox({ saveId, gameTime });
    const contacts = await MessageService.listContacts({ saveId });
    // ★★2026-11-05（雷实机反馈）：双向会话的第二侧 —— **玩家已发出的话**（`direction:'out'`）。
    //   ★旁路字段：不进 `messages`（收件箱/角标语义不动），只给前端会话详情合并展示。
    const sent = await MessageService.listSent({ saveId });
    // ★当前辰序数（唯一权威 = `characterPositionAuthority.chenIndex`；探针/前端同源）
    const nowChen = require('../services/characterPositionAuthority').chenIndex(gameTime);
    res.json({ success: true, data: { messages, contacts, sent, gameTime, nowChen } });
  } catch (e) {
    Logger.error('[Messages] 收件箱失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

/** POST /api/saves/:saveId/messages/read · body `{ entryId }` */
router.post('/:saveId/messages/read', async (req, res) => {
  try {
    const { saveId } = req.params;
    // ★★写面守卫（2026-09-24 · `会典86 §十二-⑮` 同族 · `P2-20260924-T1h`）：
    //   本路由同样挂 `optionalAuth` 且原先**无 owner 校验** ⇒ **未鉴权即可标记别人档里的传音为已读**。
    if (!(await guardSaveWrite(req, res, { saveId }))) return;
    const entryId = String(req.body?.entryId || '');
    if (!entryId) return res.status(400).json({ success: false, error: 'entryId 必填' });
    const { gameTime } = await _gameTimeOf(saveId);
    const r = await MessageService.markRead({ saveId, entryId, gameTime });
    res.json({ success: true, data: r });
  } catch (e) {
    Logger.error('[Messages] 已读失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /api/saves/:saveId/messages/send · body `{ characterId, content, arriveInChen? }`
 * ★**作者/系统口**（AI 决断接线后由决断链调用同一服务）；★仍走**信物闸**与**防刷屏**。
 */
router.post('/:saveId/messages/send', async (req, res) => {
  try {
    const { saveId } = req.params;
    // ★★写面守卫（同上）：**未鉴权即可往别人的档里发传音**（= 替别的玩家收到"她"的信）⇒ 必须登录 + 档主一致
    if (!(await guardSaveWrite(req, res, { saveId }))) return;
    const characterId = String(req.body?.characterId || '');
    const content = String(req.body?.content || '');
    const arriveInChen = req.body?.arriveInChen;
    const { gameTime, gameId } = await _gameTimeOf(saveId);
    if (!gameTime) return res.status(400).json({ success: false, error: '存档无游戏时间' });
    const PositionAuthority = require('../services/characterPositionAuthority');
    const nowChen = PositionAuthority.chenIndex(gameTime);
    // ★★2026-10-08（`TD-20261008-VOICE-BEAD` B1/B4/B5）：**扩展位必须在路由面可达** ——
    //   此前本口**只转发 6 个参数**，`channel`/`fromSceneId`/`source`/`kind`/`threadId`/`payload`
    //   全被丢弃 ⇒ ★服务层新加的形状（发生地/来源/种类）与 `trace` 的两道闸
    //   （**无场景拒绝** + 收件箱排除）在 **HTTP 面不可达** = 生产死码。
    //   （P3 独立反核于 2026-10-08 抓获：关掉整段 trace 拒绝，锚 8/8 照样绿 ⇒ 属"写了却没有证据"。）
    //   ★本批只**转发**参数，不新增行为：不给默认值、不做业务判断（零业务逻辑纪律）。
    const r = await MessageService.sendMessage({
      gameId, saveId, fromCharacterId: characterId, content, gameTime,
      arriveAtChen: Number.isFinite(Number(arriveInChen)) ? nowChen + Number(arriveInChen) : undefined,
      channel: req.body?.channel,
      fromSceneId: req.body?.fromSceneId,
      source: req.body?.source,
      kind: req.body?.kind,
      threadId: req.body?.threadId,
      payload: req.body?.payload,
      // ★2026-10-08（P3 第二轮反核抓获）：`toType`/`toId` **是本批新参数化的键**，
      //   首版只转发了前 6 键 ⇒ ★**"角色↔角色"这条新能力在 HTTP 面依旧不可达**
      //   （与首轮 `channel`/`fromSceneId` 是**同一族死码**——同一处方开两次）。
      //   ★`V7` 锚原先只钉 6 键 ⇒ 锚与实现**一起漏**；已扩到 8 键。
      toType: req.body?.toType,
      toId: req.body?.toId
    });
    if (!r.ok) return res.status(409).json({ success: false, error: r.code, code: r.code });
    res.json({ success: true, data: r });
  } catch (e) {
    Logger.error('[Messages] 发送失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /api/saves/:saveId/messages/token · body `{ characterId, grant? }`
 * ★**互换传音号**（= 你说的"信物"）：`grant!==false` ⇒ 建立信道；`grant===false` ⇒ 解除。
 * ★本接口是**框架口**（作者/开发用）；★正式的"交换信物"交互（对话里给号）留待接线。
 */
router.post('/:saveId/messages/token', async (req, res) => {
  try {
    const { saveId } = req.params;
    // ★2026-10-08（`TD-20261008-VOICE-BEAD` B5）：**补写面守卫** ——
    //   本路由是"建立/解除传音信物"的写口，而信物**正是红线 1 的门槛本身**
    //   ⇒ 无守卫 = 未登录者可替**任意存档**自建信物 ⇒ ★**信物闸被跨档绕过**。
    //   （`P2-20260924-T1h` 当初"治本"只覆盖了 read/send，本处是漏网的第三处。）
    if (!(await guardSaveWrite(req, res, { saveId }))) return;
    const characterId = String(req.body?.characterId || '');
    if (!characterId) return res.status(400).json({ success: false, error: 'characterId 必填' });
    const grant = req.body?.grant !== false;
    const name = (await Character.findById(characterId).select('name').lean())?.name || characterId;
    const ok = await MessageService.setVoiceToken({ saveId, characterId, on: grant, characterName: name });
    res.json({ success: true, data: { characterId, granted: grant, ok } });
  } catch (e) {
    Logger.error('[Messages] 信道开关失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;
