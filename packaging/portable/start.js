#!/usr/bin/env node
const path = require('path');
const fs = require('fs');
const { startPortable, stopPortable } = require('../lib/portable-launcher');
function arg(name, fallback) { const i = process.argv.indexOf(name); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; }
let launcherRoot = process.cwd();
function launcherLog(event, value) {
  try {
    const file = path.join(launcherRoot, 'logs', 'launcher.log');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${event} ${typeof value === 'string' ? value : JSON.stringify(value)}\n`, 'utf8');
  } catch (_) { /* 保留原始错误 */ }
}
async function main() {
  const root = path.resolve(arg('--root', path.resolve(__dirname, '../..')));
  launcherRoot = root;
  if (process.argv.includes('--stop')) {
    const result = await stopPortable({ root });
    launcherLog('stop', result);
    console.log(JSON.stringify({ ...result, ready: false }));
    if (result.stopped !== true) {
      console.error('[Portable] 停止未完成：仍有进程未停止或端口未释放，请查看 logs/launcher.log');
      process.exitCode = 1;
    }
    return;
  }
  const result = await startPortable({ root, port: arg('--port', null), mongoPort: arg('--mongo-port', null), mongo: process.argv.includes('--mongo'), noBrowser: process.argv.includes('--no-browser') });
  launcherLog('start', result);
  console.log(JSON.stringify({ ...result, ready: true }));
}
main().catch(error => {
  launcherLog('error', error.stack || error.message);
  console.error(`[Portable] ${error.message}`);
  console.error(`[Portable] 详细日志: ${path.join(launcherRoot, 'logs', 'launcher.log')}`);
  process.exitCode = 1;
});
