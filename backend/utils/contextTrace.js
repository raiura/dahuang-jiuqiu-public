/**
 * context-trace 上下文链路追踪（2026-08-24 雷定音：精细设置与链路需更细追踪，影响玩家体验）
 *
 * 专门日志：backend/logs/context-trace.log——记录每轮上下文参数的实际生效值：
 *   rawDialogue 轮数（请求值 vs 钳制后）/ 导演上一息结局（prevBeat 息数）/ 独白气血息数（钳6后）/ 感知锚状态
 * 用法：contextTrace.trace('rawDialogue 轮数=3 (请求12, 场景钳制)')
 * 落盘失败静默（不阻塞主链）。
 */

const fs = require('fs');
const path = require('path');

const LOG_FILE = path.join(__dirname, '../logs/context-trace.log');

function trace(entry) {
  try {
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${entry}\n`);
  } catch (_) { /* 落盘失败静默 */ }
}

module.exports = { trace };