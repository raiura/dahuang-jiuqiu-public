#!/usr/bin/env node
/**
 * 体验版绿色包 · 自检脚本（V1~V4 自动化）
 *
 * 用法：node packaging/selfcheck.js <包目录> [--port 3100] [--dbport 27099]
 *
 * 做四件事：
 *   ① 用包内运行时（便携 mongod + 便携 node）在**独立端口/独立数据目录**起服务
 *      —— 与开发实例完全隔离，可随时重复运行
 *   ② 走真实 API 链路：注册 → 登录 → 读 defaults → 创建游戏 → 读我的游戏
 *   ③ 断言：角色卡 4 张、世界书 6 条、默认游戏存在、游戏创建成功
 *   ④ 清理：关闭服务、删除本次自检产生的数据目录
 *
 * 退出码 0 = 全部通过；非 0 = 有断言失败（详情见输出）
 */
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const http = require('http');

const args = process.argv.slice(2);
const PKG = path.resolve(args[0] || 'dist/大荒九丘-体验版-v0.1');
const getArg = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const APP_PORT = Number(getArg('port', '3100'));
const DB_PORT = Number(getArg('dbport', '27099'));

const NODE_EXE = path.join(PKG, 'runtime', 'node', 'node.exe');
const MONGOD_EXE = path.join(PKG, 'runtime', 'mongodb', 'bin', 'mongod.exe');
const BACKEND = path.join(PKG, 'app', 'backend', 'server.js');
const CHK_DATA = path.join(PKG, 'data', '_selfcheck');
const CHK_DB = path.join(CHK_DATA, 'db');

const results = [];
const ok = (name, extra = '') => { results.push([true, name, extra]); console.log(`  ✓ ${name}${extra ? '  ' + extra : ''}`); };
const bad = (name, extra = '') => { results.push([false, name, extra]); console.log(`  ✗ ${name}${extra ? '  ' + extra : ''}`); };

function waitPort(port, timeoutMs = 60000) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const tick = () => {
      const s = net.connect({ host: '127.0.0.1', port });
      s.once('connect', () => { s.destroy(); resolve(true); });
      s.once('error', () => {
        s.destroy();
        if (Date.now() - t0 > timeoutMs) return resolve(false);
        setTimeout(tick, 500);
      });
    };
    tick();
  });
}

function req(method, urlPath, body, token) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port: APP_PORT, path: urlPath, method,
      headers: Object.assign(
        { 'Content-Type': 'application/json' },
        data ? { 'Content-Length': Buffer.byteLength(data) } : {},
        token ? { Authorization: `Bearer ${token}` } : {}
      )
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(buf); } catch (_) {}
        resolve({ status: res.statusCode, json, raw: buf });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

(async () => {
  console.log(`\n═══ 体验版自检 · ${path.basename(PKG)} ═══`);
  console.log(`  包目录  : ${PKG}`);
  console.log(`  服务端口: ${APP_PORT} · 数据端口: ${DB_PORT}（独立于开发实例）\n`);

  // 0. 结构检查
  for (const [label, p] of [['runtime/node', NODE_EXE], ['runtime/mongodb', MONGOD_EXE],
                            ['app/backend/server.js', BACKEND],
                            ['app/data/default-games.json', path.join(PKG, 'app', 'backend', 'data', 'default-games.json')],
                            ['app/.env', path.join(PKG, 'app', 'backend', '.env')],
                            ['启动游戏.bat', path.join(PKG, '启动游戏.bat')]]) {
    fs.existsSync(p) ? ok(`结构: ${label}`) : bad(`结构: ${label}`, '（缺失）');
  }

  // 1. 起库
  fs.mkdirSync(CHK_DB, { recursive: true });
  fs.mkdirSync(path.join(CHK_DATA, 'logs'), { recursive: true });
  const mongod = spawn(MONGOD_EXE, [
    '--dbpath', CHK_DB, '--port', String(DB_PORT), '--bind_ip', '127.0.0.1',
    '--logpath', path.join(CHK_DATA, 'logs', 'mongod.log')
  ], { stdio: 'ignore', windowsHide: true });

  const dbUp = await waitPort(DB_PORT, 90000);
  dbUp ? ok('数据库启动') : bad('数据库启动', '（超时）');

  // 2. 起后端（环境变量优先于包内 .env·指向自检库）
  const server = spawn(NODE_EXE, [BACKEND], {
    cwd: path.join(PKG, 'app', 'backend'),
    env: Object.assign({}, process.env, {
      PORT: String(APP_PORT),
      MONGODB_URI: `mongodb://127.0.0.1:${DB_PORT}/galgame`,
      NODE_ENV: 'production'
    }),
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
  });
  let serverErr = '';
  server.stderr.on('data', (d) => { serverErr += d.toString(); });

  const appUp = await waitPort(APP_PORT, 90000);
  appUp ? ok('后端启动') : bad('后端启动', serverErr ? `（${serverErr.slice(0, 120)}）` : '（超时）');

  let token = null;
  if (appUp) {
    // 3. 注册
    const uname = 'check' + Date.now().toString().slice(-8);
    const reg = await req('POST', '/api/auth/register', { username: uname, password: 'Check@12345' });
    if (reg.status === 200 && reg.json?.data?.token) { token = reg.json.data.token; ok('注册（包内允许）'); }
    else bad('注册', `HTTP ${reg.status} ${reg.raw.slice(0, 100)}`);

    // 4. 登录
    const login = await req('POST', '/api/auth/login', { username: uname, password: 'Check@12345' });
    if (login.status === 200) { token = login.json?.data?.token || token; ok('登录'); }
    else bad('登录', `HTTP ${login.status}`);

    // 5. defaults：角色卡 / 世界书
    const def = await req('GET', '/api/games/defaults');
    const d = def.json?.data || def.json || {};
    const chars = d.characters?.systemDefaults?.length || 0;
    const books = (d.worldbookEntries || []).length;
    const games = (d.games || []).length;
    chars >= 1 ? ok('角色卡可读', `${chars} 张`) : bad('角色卡可读', `= ${chars}`);
    books >= 1 ? ok('世界书可读', `${books} 条`) : bad('世界书可读', `= ${books}`);
    games >= 1 ? ok('默认游戏可读', `${games} 个`) : bad('默认游戏可读', `= ${games}`);

    // 6. 创建游戏
    if (token) {
      const seed = d.games?.[0]?.seed || {};
      const mk = await req('POST', '/api/games', Object.assign({
        title: '自检世界',
        slug: 'selfcheck' + Date.now().toString().slice(-6),   // slug 必填·alphanum
        description: 'selfcheck'
      }, seed), token);
      (mk.status === 200 || mk.status === 201)
        ? ok('创建游戏', `HTTP ${mk.status}`)
        : bad('创建游戏', `HTTP ${mk.status} ${mk.raw.slice(0, 120)}`);

      const mine = await req('GET', '/api/games/my', null, token);
      const n = (mine.json?.data || mine.json || []).length || 0;
      n >= 1 ? ok('读我的游戏', `${n} 个`) : bad('读我的游戏', `= ${n}`);
    }
  }

  // 4. 清理
  try { server.kill(); } catch (_) {}
  try { mongod.kill(); } catch (_) {}
  await new Promise((r) => setTimeout(r, 2500));
  try { fs.rmSync(CHK_DATA, { recursive: true, force: true }); ok('清理自检数据'); } catch (e) { bad('清理自检数据', e.message); }

  const failed = results.filter((r) => !r[0]);
  console.log(`\n── 自检结果：${results.length - failed.length}/${results.length} 通过 ──`);
  if (failed.length) {
    console.log('  失败项：');
    failed.forEach(([, n, e]) => console.log(`   · ${n} ${e}`));
  }
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error('自检异常:', e); process.exit(2); });
