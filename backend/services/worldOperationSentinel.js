/**
 * worldOperationSentinel.js — 世界运转哨点（生产端可观测性）
 *
 * 与 promptAuditService（消费端哨点：S/N/U 系列，审计对话/独白 prompt）对应——
 * 本模块是**生产端哨点**：审计"世界在无人观测处如何运转、如何成珠"。
 *
 * 职责（零 AI，纯结构化记录）：
 *   WS-01 时间推进：advanceHours / 跨天 / heartbeatEvents 类型统计 / 演化触发
 *   WS-02 演化推演：重要角色数 / 各规则产珠数（move/threadDriven/spatialAffinity）
 *   WS-03 日凝练：owner / 是否产出 / 素材数 / 骨架日标记（EXP-007 可观测化）
 *
 * 单开日志：backend/logs/world-operation-sentinel.log（JSONL，一行一记录）
 * 记录粒度：每事件一条，供观测台/脚本聚合（不写数据库，不阻塞主流程）。
 *
 * @module services/worldOperationSentinel
 * @author 千目凝珠工作组
 */

const fs = require('fs');
const path = require('path');

const LOG_DIR = path.join(__dirname, '..', 'logs');
const LOG_FILE = path.join(LOG_DIR, 'world-operation-sentinel.log');

// 确保日志目录存在
try {
  if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
} catch (e) { /* 非阻塞 */ }

/**
 * 写一条哨点记录（JSONL 追加）
 * @param {String} type - 哨点类型：advance | evolve | day_condense | month_condense | year_condense
 * @param {Object} data - 哨点数据（扁平化，可 JSON 序列化）
 */
function log(type, data = {}) {
  try {
    const entry = {
      ts: new Date().toISOString(),
      type,
      ...data
    };
    fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + '\n', 'utf8');
    return entry;
  } catch (e) {
    // 哨点失败不阻塞主流程（可观测性本身不能成为故障点）
    return null;
  }
}

/**
 * WS-01 时间推进哨点
 * 调用点：userSaves.js PUT /:id/time 末尾
 */
function logAdvance({ saveId, gameId, advanceHours, newGameTime, crossedHours, heartbeatEvents, evolveTriggered }) {
  // 心跳类型统计
  const heartbeatTypes = {};
  for (const ev of (heartbeatEvents || [])) {
    const t = ev?.eventType || ev?.type || 'unknown';
    heartbeatTypes[t] = (heartbeatTypes[t] || 0) + 1;
  }
  const crossed = (crossedHours || []).map(h => h.type).filter(Boolean);

  return log('advance', {
    saveId,
    gameId,
    advanceHours,
    crossedDay: crossed.includes('day'),
    crossed,
    gameTime: newGameTime ? `${newGameTime.year}-${newGameTime.month}-${newGameTime.day} H${newGameTime.hour}` : null,
    heartbeatTypes,
    heartbeatTotal: (heartbeatEvents || []).length,
    evolveTriggered: !!evolveTriggered
  });
}

/**
 * WS-02 演化推演哨点
 * 调用点：userSaves.js evolve() 调用后
 * 注意：调用方（userSaves.js）只能感知 evolve 返回的珠子，无法感知"重要角色总数"——
 *       importantNpcCount 语义为产珠角色数（beadOwnerCount），非演化总角色数。
 */
function logEvolve({ gameId, saveId, daysPassed, actualDays, crossedDay, importantNpcCount, beadOwnerCount, beadCount, beadTypes }) {
  return log('evolve', {
    gameId,
    saveId,
    daysPassed,
    actualDays,
    crossedDay: !!crossedDay,
    importantNpcCount,
    beadOwnerCount,
    beadCount,
    beadTypes: beadTypes || {}
  });
}

/**
 * WS-03 日凝练哨点
 * 调用点：condenserQueue.js _handleConsolidateDay 各出口（产出/幂等/跳过/失败）
 *
 * skeletonDay 语义（雷定音 2026-08-17）：
 *   骨架日 = 无任何角色行迹的日（素材只有世界心跳/时间推进——凝练空转，EXP-007 拦截对象）
 *   观外行迹日 = 有角色行迹珠（move/未来交谈/战斗/修炼等）——即使极简，一样产日珠（观外凝练）
 *   判定由调用方（condenserQueue）计算 hasCharacterTrace 后传入，本函数只记录。
 */
function logDayCondense({ saveId, gameId, ownerType, ownerId, day, action, sourceBeadCount, skeletonDay, entryId }) {
  return log('day_condense', {
    saveId,
    gameId,
    ownerType,
    ownerId: String(ownerId || '').slice(0, 30),
    day,
    action,             // condensed | idempotent_skip | silent_skip | no_beads | failed
    sourceBeadCount,
    skeletonDay: !!skeletonDay,   // EXP-007：素材仅心跳/移动（无对话/独白）
    entryId
  });
}

module.exports = {
  log,
  logAdvance,
  logEvolve,
  logDayCondense,
  LOG_FILE
};
