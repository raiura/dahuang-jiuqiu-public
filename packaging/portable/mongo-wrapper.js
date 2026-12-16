/** DIST-5 · mongo控制包装器：本地token证明归属，负责停止真实mongod。 */
const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');
const args = process.argv.slice(2);
const mongodIndex = args.indexOf('--mongod');
if (mongodIndex < 0 || !args[mongodIndex + 1]) throw new Error('mongo-wrapper需要--mongod');
const mongodPath = args[mongodIndex + 1];
const mongoArgs = args.slice(mongodIndex + 2);
const token = process.env.DHJQ_HEALTH_TOKEN || '';
const controlPath = process.env.DHJQ_MONGO_CONTROL || '';
if (!token || !controlPath) throw new Error('mongo-wrapper需要token与控制文件路径');
const child = spawn(mongodPath, mongoArgs, { stdio: 'inherit' });
let stopping = false;
function stopChild() {
  if (stopping) return;
  stopping = true;
  try { child.kill(); } catch (_) { /* 已退出 */ }
  setTimeout(() => {
    if (child.exitCode == null) {
      if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }).unref();
      else { try { child.kill('SIGKILL'); } catch (_) {} }
    }
  }, 3000).unref();
}
const server = http.createServer((req, res) => {
  if (req.headers['x-dsh-token'] !== token) { res.writeHead(403); res.end('forbidden'); return; }
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, instanceToken: token, wrapperPid: process.pid, childPid: child.pid, mongodPath, dbpath: mongoArgs[mongoArgs.indexOf('--dbpath') + 1] || '' }));
    return;
  }
  if (req.url === '/stop' && req.method === 'POST') {
    res.writeHead(200, { 'Content-Type: ' : 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    stopChild();
    return;
  }
  res.writeHead(404); res.end('not-found');
});
child.on('exit', code => { server.close(() => process.exit(code || 0)); });
process.on('SIGTERM', stopChild);
process.on('SIGINT', stopChild);
process.on('exit', () => { if (child && child.exitCode == null) { try { child.kill('SIGKILL'); } catch (_) {} } });
server.listen(0, '127.0.0.1', () => {
  fs.mkdirSync(require('path').dirname(controlPath), { recursive: true });
  fs.writeFileSync(controlPath, JSON.stringify({ port: server.address().port, wrapperPid: process.pid, childPid: child.pid, dbpath: mongoArgs[mongoArgs.indexOf('--dbpath') + 1] || '', mongodPath }), 'utf8');
});
