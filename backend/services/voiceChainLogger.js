/**
 * ★传音链专用日志（`backend/logs/voice-chain.log`）
 *
 * ★**与探针档（`guanwai-probes.log`）的分工**：
 *   ★探针档 = 事件流（每条一行 · 全系统共用 · 传音链被淹没在 0.1% 里）
 *   ★本档 = **旅程流**（一条信 = 一条线 · 传音架构自己的可观测面）
 *
 * ★**一条信的旅程**（五段）：
 *   ① 发出（sendMessage）→ ② 到达（arriveAtChen ≤ nowChen · 收件箱可见）
 *   ③ 已读（markRead）→ ④ 回话（replyToMessageId → 对话珠）
 *   ⑤ 凝练（day consolidation → 进她的日珠）
 *
 * ★**格式**：`[ISO时间] [VOICE] <entryId> <阶段> <关键字段>`
 * ★**追一条信**：`Select-String -Pattern '<entryId>' backend/logs/voice-chain.log`
 *
 * ★★红线：★**不在这里判闸**（闸的唯一权威在 `messageBeadService.sendMessage`）——
 *   本件只**记**，不**判**（★与探针档同纪律：观测不改行为）。
 */

const fs = require('fs');
const path = require('path');

const LOG_FILE = path.join(__dirname, '..', 'logs', 'voice-chain.log');

/**
 * ★写一行传音链日志
 * @param {string} entryId 传音珠的 entryId（唯一键）
 * @param {string} stage 阶段（`发出` / `已读` / `回话` / `凝练`）
 * @param {string} detail 关键字段（来源/信道/内容/到达辰/读辰/回话珠/日珠）
 */
function logVoiceChain(entryId, stage, detail) {
  const line = `[${new Date().toISOString()}] [VOICE] ${entryId} ${stage} ${detail}\n`;
  try {
    const f = require('../utils/logPath').logFilePath('voice-chain.log'); // 支持 DAHUANG_LOG_DIR 干净目录
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, line, 'utf8');
  } catch (e) {
    // ★日志失败不许拖垮主流程（与探针档同纪律）
  }
}

/** ★发出（`sendMessage` 成功后） */
function logSend({ entryId, source, channel, fromCharacterId, fromName, content, arriveAtChen, nowChen }) {
  const contentPreview = String(content || '').slice(0, 30);
  logVoiceChain(entryId, '发出',
    `来源=${source} 信道=${channel} 角色=${fromName || fromCharacterId} 到达辰=${arriveAtChen}（当前辰=${nowChen}）内容=${contentPreview}`);
}

/** ★已读（`markRead` 成功后） */
function logRead({ entryId, readAtChen, nowChen }) {
  logVoiceChain(entryId, '已读', `读辰=${readAtChen}（当前辰=${nowChen}）`);
}

/** ★回话（`dialogueBeadService.openDialogue` 后补 `replyToMessageId` 后） */
function logReply({ messageEntryId, dialogueEntryId, characterId }) {
  logVoiceChain(messageEntryId, '回话', `→ 对话珠=${dialogueEntryId} 角色=${characterId}`);
}

/** ★凝练（日凝练把传音珠收进日珠后） */
function logConsolidate({ messageEntryId, dayBeadEntryId, day }) {
  logVoiceChain(messageEntryId, '凝练', `→ 日珠=${dayBeadEntryId} 日=${day}`);
}

module.exports = { logVoiceChain, logSend, logRead, logReply, logConsolidate };
