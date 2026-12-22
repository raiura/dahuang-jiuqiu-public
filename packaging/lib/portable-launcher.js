/** DIST-3 · Windows便携启动器：布局/环境/PID/健康等待。 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn, execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);
const net = require('net');
const crypto = require('crypto');
const os = require('os');

const DEFAULTS = { port: 3100, mongoPort: 27017, mongoUri: 'mongodb://127.0.0.1:27017/dhjq_portable', healthTimeoutMs: 30000, openBrowser: true, startMongo: false, mongoCacheSizeGB: 1 };
function readPortableConfig(root) {
  const file = path.join(root, 'config', 'portable.json');
  let extra = {};
  try { extra = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { /* 缺省配置 */ }
  return { ...DEFAULTS, ...extra };
}
function resolvePortableLayout(root = process.cwd()) {
  const absolute = path.resolve(root);
  const config = readPortableConfig(absolute);
  return {
    root: absolute,
    backendDir: path.join(absolute, 'backend'),
    backendEntry: path.join(absolute, 'backend', 'server.js'),
    publicDir: path.join(absolute, 'public'),
    dataDir: path.join(absolute, 'data'),
    logDir: path.join(absolute, 'logs'),
    runDir: path.join(absolute, 'run'),
    mongoDataDir: path.join(absolute, 'data', 'mongo'),
    nodePath: fs.existsSync(path.join(absolute, 'runtime', 'node.exe')) ? path.join(absolute, 'runtime', 'node.exe') : process.execPath,
    config,
  };
}
function readLocalEnv(root) {
  const out = {};
  try {
    for (const line of fs.readFileSync(path.join(root, 'config', 'local.env'), 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    }
  } catch (_) { /* 首次启动尚无local.env */ }
  return out;
}
function ensureLocalSecrets(layout) {
  const file = path.join(layout.root, 'config', 'local.env');
  const existing = readLocalEnv(layout.root);
  const jwtValid = existing.JWT_SECRET && existing.JWT_SECRET.length >= 32;
  const encryptionValid = existing.AI_KEY_ENCRYPTION_SECRET && existing.AI_KEY_ENCRYPTION_SECRET.length >= 32;
  if (jwtValid && encryptionValid) return { created: false, file };
  const jwtSecret = jwtValid ? existing.JWT_SECRET : crypto.randomBytes(48).toString('hex');
  const encryptionSecret = encryptionValid ? existing.AI_KEY_ENCRYPTION_SECRET : crypto.randomBytes(48).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const kept = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(line => line.trim() && !/^\s*(?:JWT_SECRET|AI_KEY_ENCRYPTION_SECRET)\s*=/.test(line)) : [];
  fs.writeFileSync(file, [...kept, `JWT_SECRET=${jwtSecret}`, `AI_KEY_ENCRYPTION_SECRET=${encryptionSecret}`].join('\n') + '\n', 'utf8');
  return { created: true, file, createdFields: [...(jwtValid ? [] : ['JWT_SECRET']), ...(encryptionValid ? [] : ['AI_KEY_ENCRYPTION_SECRET'])] };
}
function buildBackendEnv(layout, extra = {}) {
  return {
    ...process.env,
    ...readLocalEnv(layout.root),
    PORT: String(layout.config.port),
    HOST: '127.0.0.1',
    MONGODB_URI: layout.config.mongoUri,
    DATA_DIR: layout.dataDir,
    LOG_DIR: layout.logDir,
    PUBLIC_DIR: layout.publicDir,
    NODE_ENV: 'production',
    ...extra,
  };
}
function buildStartPlan(layout, instanceToken = null) {
  const backend = { command: layout.nodePath, args: [layout.backendEntry], cwd: layout.backendDir, env: buildBackendEnv(layout, { DHJQ_HEALTH_TOKEN: instanceToken, DHJQ_PORTABLE_ROOT: layout.root }) };
  const mongodCommand = layout.config.mongodPath ? path.resolve(layout.root, layout.config.mongodPath) : (fs.existsSync(path.join(layout.root, 'runtime', 'mongodb', 'bin', 'mongod.exe')) ? path.join(layout.root, 'runtime', 'mongodb', 'bin', 'mongod.exe') : 'mongod');
  // ★2026-12-22 MONGO-OOM：WiredTiger 默认按物理内存约一半分配缓存（23.7GB 机实测 11.6GB；本机旧包日志 cache_size=15845M），
  // 小库也会把整机拖到 out of memory。便携包默认限制 1GB，可用 config/portable.json 的 mongoCacheSizeGB 覆写（>=0.25）。
  const cacheRaw = Number(layout.config.mongoCacheSizeGB);
  const mongoCacheSizeGB = Number.isFinite(cacheRaw) && cacheRaw >= 0.25 ? cacheRaw : DEFAULTS.mongoCacheSizeGB;
  const mongo = layout.config.startMongo ? {
    command: layout.nodePath,
    args: [path.join(layout.root, 'packaging', 'portable', 'mongo-wrapper.js'), '--mongod', mongodCommand, '--dbpath', layout.mongoDataDir, '--port', String(layout.config.mongoPort), '--bind_ip', '127.0.0.1', '--logpath', path.join(layout.logDir, 'mongo.log'), '--wiredTigerCacheSizeGB', String(mongoCacheSizeGB)],
    cwd: layout.root,
    env: buildBackendEnv(layout, { DHJQ_HEALTH_TOKEN: instanceToken, DHJQ_PORTABLE_ROOT: layout.root, DHJQ_MONGO_CONTROL: path.join(layout.runDir, 'mongod-control.json') }),
  } : null;
  return { backend, mongo };
}
function writePid(file, pid, meta = {}) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ pid, startedAt: new Date().toISOString(), ...meta })); }
function readPidRecord(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } }
function readPid(file) { const record = readPidRecord(file); return record?.pid || null; }
function removePid(file) { try { fs.rmSync(file, { force: true }); } catch (_) { /* 已不存在 */ } }
function isPidAlive(pid) { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (_) { return false; } }
function stopPid(pid, signal = 'SIGTERM') {
  if (!isPidAlive(pid)) return;
  if (process.platform === 'win32' && signal === 'SIGKILL') {
    try { const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); killer.unref(); return; } catch (_) { /* fall through */ }
  }
  try { process.kill(pid, signal); } catch (_) { /* 已退出 */ }
}
async function waitForExit(pid, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  stopPid(pid, 'SIGKILL');
  const hardDeadline = Date.now() + 1000;
  while (Date.now() < hardDeadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`process did not exit: ${pid}`);
}
async function waitForHealth({ port, token = null, expectedPid = null, timeoutMs = 30000, isAlive = () => true }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive()) throw new Error('backend exited before health');
    const ok = await new Promise(resolve => {
      const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 1000 }, res => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => {
          let parsed = {};
          try { parsed = JSON.parse(body || '{}'); } catch (_) { resolve(false); return; }
          const tokenOk = !token || parsed.instanceToken === token;
          const pidOk = expectedPid == null || Number(parsed.pid) === Number(expectedPid);
          resolve(res.statusCode === 200 && tokenOk && pidOk);
        });
        res.on('error', () => resolve(false));
      });
      req.on('timeout', () => { req.destroy(); resolve(false); });
      req.on('error', () => resolve(false));
    });
    if (ok) return true;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`health timeout: ${port}`);
}
function openBrowser(url) {
  const command = process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.unref();
}
function assertPortablePort(port) {
  const n = Number(port);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`非法端口: ${port}`);
  if ([3000, 3001, 3516].includes(n)) throw new Error(`保留端口不可用于便携启动: ${n}`);
}
async function getProcessInfo(pid) {
  let tempDir = null;
  try {
    if (process.platform === 'win32') {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-proc-'));
      const infoPath = path.join(tempDir, 'process.json');
      const command = `Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}" | Select-Object ExecutablePath,CommandLine | ConvertTo-Json -Compress | Out-File -LiteralPath '${infoPath.replace(/'/g, "''")}' -Encoding utf8`;
      const pwsh = process.env.PORTABLE_PWSH_PATH || (fs.existsSync('C:\\Users\\Administrator\\pwsh7\\pwsh.exe') ? 'C:\\Users\\Administrator\\pwsh7\\pwsh.exe' : 'powershell.exe');
      await execFileAsync(pwsh, ['-NoProfile', '-NonInteractive', '-Command', command], { timeout: 3000, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] });
      const text = fs.readFileSync(infoPath, 'utf8').replace(/^\uFEFF/, '');
      return JSON.parse(text || '{}');
    }
    const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'args='], { timeout: 2000 });
    return { CommandLine: stdout.trim() };
  } catch (_) { return null; } finally { if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true }); }
}
function argValue(commandLine, flag) {
  const match = String(commandLine || '').match(new RegExp(`(?:^|\\s)${flag}(?:=|\\s+)(?:"([^"]*)"|'([^']*)'|(\\S+))`, 'i'));
  return match ? (match[1] || match[2] || match[3] || '') : '';
}
function readMongoControl(layout) { try { return JSON.parse(fs.readFileSync(path.join(layout.runDir, 'mongod-control.json'), 'utf8')); } catch (_) { return null; } }
function mongoControlRequest(control, pathName, method, token) {
  return new Promise(resolve => {
    const req = http.request({ host: '127.0.0.1', port: control.port, path: pathName, method, headers: { 'x-dsh-token': token }, timeout: 1500 }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => text += chunk);
      res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(text || '{}') }); } catch (_) { resolve({ status: res.statusCode, body: {} }); } });
    });
    req.on('error', () => resolve({ status: 0, body: {} }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: {} }); });
    req.end();
  });
}
async function verifyMongoProcess(record, layout) {
  if (!record || record.root !== layout.root || !record.token || record.kind !== 'mongo' || !isPidAlive(record.pid)) return false;
  const control = readMongoControl(layout);
  if (!control || control.wrapperPid !== record.pid || control.dbpath !== record.dbpath) return false;
  const health = await mongoControlRequest(control, '/health', 'GET', record.token);
  return health.status === 200 && health.body.instanceToken === record.token && health.body.wrapperPid === record.pid && health.body.childPid === control.childPid && health.body.dbpath === record.dbpath;
}
async function stopMongoViaControl(record, layout) {
  const control = readMongoControl(layout);
  if (!control) return false;
  const response = await mongoControlRequest(control, '/stop', 'POST', record.token);
  if (response.status !== 200) return false;
  try { await waitForExit(record.pid); } catch (_) { return false; }
  if (control.childPid) {
    if (isPidAlive(control.childPid)) stopPid(control.childPid, 'SIGKILL');
    try { await waitForExit(control.childPid); } catch (_) { return false; }
  }
  return true;
}
function normalizeProcessPath(value) {
  return String(value || '').replace(/\//g, '\\').replace(/^"+|"+$/g, '').toLowerCase();
}
async function isBackendCommandLine(record, layout) {
  const info = await getProcessInfo(record.pid);
  if (!info) return false;
  const commandLine = String(info.CommandLine || info.cmd || '');
  if (!commandLine) return false;
  if (process.platform === 'win32') {
    const executable = info.ExecutablePath ? normalizeProcessPath(info.ExecutablePath) : '';
    if (executable && executable !== normalizeProcessPath(layout.nodePath)) return false;
    return normalizeProcessPath(commandLine).includes(normalizeProcessPath(layout.backendEntry));
  }
  if (info.ExecutablePath && path.resolve(info.ExecutablePath) !== path.resolve(layout.nodePath)) return false;
  return commandLine.includes(layout.backendEntry);
}
async function inspectBackendProcess(record, layout) {
  if (!record || !record.pid || record.root !== layout.root || !record.token || !isPidAlive(record.pid)) return { owned: false, healthy: false };
  const port = Number(record.port || layout.config.port);
  try {
    if (await waitForHealth({ port, token: record.token, expectedPid: record.pid, timeoutMs: 1500, isAlive: () => isPidAlive(record.pid) })) return { owned: true, healthy: true };
  } catch (_) { /* 健康检查不可达时用进程身份兜底 */ }
  const ownedByProcess = await isBackendCommandLine(record, layout);
  return { owned: ownedByProcess, healthy: false };
}
async function verifyOwnedProcess(record, layout) {
  if (!record || !record.pid || record.root !== layout.root || !record.token) return false;
  if (!isPidAlive(record.pid)) return false;
  if (record.kind === 'mongo') return verifyMongoProcess(record, layout);
  return (await inspectBackendProcess(record, layout)).owned;
}
function isPortListening(port, timeoutMs = 400) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port: Number(port) }, () => { socket.destroy(); resolve(true); });
    socket.setTimeout(timeoutMs, () => { socket.destroy(); resolve(false); });
    socket.on('error', () => resolve(false));
  });
}
async function waitForPortClosed(port, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isPortListening(port))) return true;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return !(await isPortListening(port));
}
async function waitForMongo({ port, timeoutMs = 15000, isAlive = () => true }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive()) throw new Error('mongod exited before ready');
    const ready = await new Promise(resolve => {
      const socket = net.connect({ host: '127.0.0.1', port }, () => { socket.destroy(); resolve(true); });
      socket.setTimeout(1000, () => { socket.destroy(); resolve(false); });
      socket.on('error', () => resolve(false));
    });
    if (ready) return true;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`mongo timeout: ${port}`);
}
async function importConfiguredStory(layout) {
  if (!layout.config.storyPack) return null;
  const packDir = path.resolve(layout.root, layout.config.storyPack);
  if (!fs.existsSync(path.join(packDir, 'manifest.json'))) return null;
  process.env.JWT_SECRET = readLocalEnv(layout.root).JWT_SECRET || process.env.JWT_SECRET;
  const { importStoryPack, readInstall } = require('./import-story');
  const { MongoClient } = require('../../backend/node_modules/mongodb');
  const installManifestPath = path.resolve(layout.root, layout.config.storyInstall || 'run/story-install.json');
  const client = new MongoClient(layout.config.mongoUri, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  try {
    const mode = readInstall(installManifestPath) ? 'upgrade' : 'first';
    return await importStoryPack({ db: client.db(), packDir, installManifestPath, mode });
  } finally { await client.close(); }
}
async function startPortable({ root = process.cwd(), port, noBrowser = false, mongo = false, mongoPort } = {}) {
  const layout = resolvePortableLayout(root);
  if (port) layout.config.port = Number(port);
  assertPortablePort(layout.config.port);
  if (mongoPort) { layout.config.mongoPort = Number(mongoPort); layout.config.mongoUri = `mongodb://127.0.0.1:${layout.config.mongoPort}/dhjq_portable`; }
  if (mongo) layout.config.startMongo = true;
  if (!fs.existsSync(layout.backendEntry)) throw new Error(`backend入口不存在: ${layout.backendEntry}`);
  fs.mkdirSync(layout.logDir, { recursive: true });
  fs.mkdirSync(layout.runDir, { recursive: true });
  fs.mkdirSync(layout.dataDir, { recursive: true });
  fs.mkdirSync(layout.mongoDataDir, { recursive: true });
  const pidFile = path.join(layout.runDir, 'backend.pid');
  const oldRecord = readPidRecord(pidFile);
  const oldPid = oldRecord?.pid || null;
  if (oldPid && isPidAlive(oldPid)) {
    const backendState = await inspectBackendProcess(oldRecord, layout);
    if (backendState.owned) {
      if (!backendState.healthy) throw new Error(`已有后端进程 pid=${oldPid} 但健康检查未通过，请先执行 stop 后重试`);
      return { alreadyRunning: true, pid: oldPid, port: oldRecord.port || layout.config.port };
    }
    // 存活但未证实归属：保留记录，由端口检查决定能否继续。
  } else if (oldPid) removePid(pidFile);
  if (await isPortListening(layout.config.port)) throw new Error(`启动端口已被占用: ${layout.config.port}（请先运行 stop 或关闭占用该端口的程序）`);
  let mongoChild = null;
  const instanceToken = crypto.randomUUID();
  ensureLocalSecrets(layout);
  const plan = buildStartPlan(layout, instanceToken);
  if (plan.mongo) {
    const mongoPidFile = path.join(layout.runDir, 'mongod.pid');
    const oldMongoRecord = readPidRecord(mongoPidFile);
    if (oldMongoRecord && await verifyOwnedProcess(oldMongoRecord, layout)) {
      // 复用本实例已运行的mongod，不重复拉起。
    } else {
      if (oldMongoRecord) removePid(mongoPidFile);
      const mongoFd = fs.openSync(path.join(layout.logDir, 'mongo.log'), 'a');
      mongoChild = spawn(plan.mongo.command, plan.mongo.args, { cwd: plan.mongo.cwd, env: plan.mongo.env, detached: true, stdio: ['ignore', mongoFd, mongoFd] });
      fs.closeSync(mongoFd);
      writePid(mongoPidFile, mongoChild.pid, { root: layout.root, token: instanceToken, kind: 'mongo', dbpath: layout.mongoDataDir, mongoPort: layout.config.mongoPort });
      mongoChild.unref();
      await waitForMongo({ port: layout.config.mongoPort, isAlive: () => isPidAlive(mongoChild.pid) });
    }
  }
  try { await importConfiguredStory(layout); } catch (error) {
    if (mongoChild) { stopPid(mongoChild.pid); await waitForExit(mongoChild.pid).catch(() => {}); removePid(path.join(layout.runDir, 'mongod.pid')); }
    throw error;
  }
  const backendLog = fs.openSync(path.join(layout.logDir, 'backend.log'), 'a');
  const child = spawn(plan.backend.command, plan.backend.args, { cwd: plan.backend.cwd, env: plan.backend.env, detached: true, stdio: ['ignore', backendLog, backendLog] });
  fs.closeSync(backendLog);
  let exited = false;
  child.once('exit', () => { exited = true; });
  child.once('error', () => { exited = true; });
  writePid(pidFile, child.pid, { root: layout.root, token: instanceToken, kind: 'backend', port: layout.config.port });
  child.unref();
  try {
    await waitForHealth({ port: layout.config.port, token: instanceToken, expectedPid: child.pid, timeoutMs: layout.config.healthTimeoutMs, isAlive: () => !exited && isPidAlive(child.pid) });
    if (exited || !isPidAlive(child.pid)) throw new Error('backend exited after health');
  } catch (error) {
    stopPid(child.pid);
    await waitForExit(child.pid).catch(() => {});
    removePid(pidFile);
    if (mongoChild) { stopPid(mongoChild.pid); await waitForExit(mongoChild.pid).catch(() => {}); removePid(path.join(layout.runDir, 'mongod.pid')); }
    throw error;
  }
  const url = `http://127.0.0.1:${layout.config.port}/`;
  if (!noBrowser && layout.config.openBrowser) openBrowser(url);
  return { started: true, pid: child.pid, port: layout.config.port, url, log: path.join(layout.logDir, 'backend.log') };
}
async function stopPortable({ root = process.cwd() } = {}) {
  const layout = resolvePortableLayout(root);
  const stopped = [];
  const unverified = [];
  const ports = {};
  for (const name of ['backend', 'mongod']) {
    const file = path.join(layout.runDir, `${name}.pid`);
    const record = readPidRecord(file);
    const pid = record?.pid || null;
    if (!pid) { if (fs.existsSync(file)) removePid(file); continue; }
    if (!isPidAlive(pid)) { removePid(file); continue; }
    if (!(await verifyOwnedProcess(record, layout))) { unverified.push(pid); continue; }
    let exited = false;
    if (record.kind === 'mongo') {
      const byControl = await stopMongoViaControl(record, layout);
      if (!byControl) {
        if (isPidAlive(pid)) { stopPid(pid); try { await waitForExit(pid); } catch (_) { /* 由下面的存活判断定性 */ } }
        const control = readMongoControl(layout);
        const childPid = control && control.childPid;
        if (childPid && isPidAlive(childPid)) {
          stopPid(childPid, 'SIGKILL');
          try { await waitForExit(childPid); } catch (_) { /* 由端口检查定性 */ }
        }
      }
      exited = !isPidAlive(pid);
    } else {
      stopPid(pid);
      try { await waitForExit(pid); } catch (_) { /* 由下面的存活判断定性 */ }
      exited = !isPidAlive(pid);
    }
    if (!exited) { unverified.push(pid); continue; }
    const port = record.kind === 'mongo' ? Number(record.mongoPort || layout.config.mongoPort) : Number(record.port || layout.config.port);
    if (port) {
      const freed = await waitForPortClosed(port);
      ports[record.kind === 'mongo' ? 'mongo' : 'backend'] = { port, listening: !freed };
    }
    removePid(file);
    stopped.push(pid);
  }
  const portListening = Object.values(ports).some(item => item.listening);
  return { stopped: unverified.length === 0 && !portListening, pids: stopped, unverified, ports };
}
module.exports = { resolvePortableLayout, buildBackendEnv, buildStartPlan, writePid, readPid, readPidRecord, removePid, isPidAlive, waitForHealth, startPortable, stopPortable, assertPortablePort, verifyOwnedProcess, readLocalEnv, ensureLocalSecrets, importConfiguredStory, isPortListening };
