#!/usr/bin/env node
/**
 * 大荒九丘 · 体验版（绿色包）组装脚本
 *
 * 产出：dist/大荒九丘-体验版-v<ver>/  以及同名 .zip
 *
 * 用法：node packaging/build-pack.js
 *
 * 设计（见 docs/运志/DESIGN-20260912-PACKAGE-DIST）：
 *   - 路线 A：便携 node + 便携 mongod + 本地代码 → 解压即用
 *   - 不含运行时数据（backend/data/*.json 大文件、数据库文件）
 *   - 角色卡 / 世界包 = backend/data/default-games.json（已有 4 角色 + 6 世界书）
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const VER = process.env.PACK_VER || '0.1';
const OUT_NAME = `大荒九丘-体验版-v${VER}`;
const DIST = path.join(ROOT, 'dist', OUT_NAME);
const DL = 'C:/mongodb-backup/downloads';

const NODE_ZIP = path.join(DL, 'node-v22.23.2-win-x64.zip');
const MONGO_ZIP = path.join(DL, 'mongodb-windows-x86_64-8.2.12.zip');

const log = (...a) => console.log('•', ...a);

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { stdio: 'inherit', ...opts });
}
// 解压：Windows 自带 tar.exe 对本 zip 支持不佳（实测 "does not look like a tar archive"），
// 统一改用 PowerShell Expand-Archive
function unzip(zip, dest) {
  sh('powershell', ['-NoProfile', '-Command',
    `Expand-Archive -LiteralPath '${zip.replace(/\//g, '\\')}' -DestinationPath '${dest.replace(/\//g, '\\')}' -Force`]);
}
function sizeMB(p) {
  let total = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else { try { total += fs.statSync(f).size; } catch (_) {} }
    }
  };
  if (fs.existsSync(p)) walk(p);
  return (total / 1024 / 1024).toFixed(1);
}

// ---------- 0. 前置检查 ----------
for (const z of [NODE_ZIP, MONGO_ZIP]) {
  if (!fs.existsSync(z)) { console.error(`✗ 缺少运行时包: ${z}`); process.exit(1); }
}

// ---------- 1. 清空输出目录（保留已备好的 runtime，避免重复解压 782MB） ----------
log(`组装目标: dist/${OUT_NAME}`);
fs.mkdirSync(path.join(DIST, 'runtime'), { recursive: true });
for (const d of ['app', 'data']) {
  fs.rmSync(path.join(DIST, d), { recursive: true, force: true });
  fs.mkdirSync(path.join(DIST, d), { recursive: true });
}

// ---------- 2. 便携 node ----------
if (fs.existsSync(path.join(DIST, 'runtime', 'node', 'node.exe'))) {
  log('便携 Node 已就绪（跳过解压）');
} else {
  log('解压便携 Node ...');
  unzip(NODE_ZIP, path.join(DIST, 'runtime'));
  const nodeDir = fs.readdirSync(path.join(DIST, 'runtime')).find((n) => n.startsWith('node-v'));
  fs.renameSync(path.join(DIST, 'runtime', nodeDir), path.join(DIST, 'runtime', 'node'));
}

// ---------- 3. 便携 mongod ----------
// ★ 只保留 mongod.exe（+ VC++ 运行库）：zip 内含 mongod.pdb 1.2GB / mongos.pdb 819MB 等
//   调试符号与多机组件，必须剔除（否则包体从 ~200MB 膨胀到 2.2GB·实测）
const MONGO_KEEP = new Set(['mongod.exe', 'vc_redist.x64.exe']);
if (fs.existsSync(path.join(DIST, 'runtime', 'mongodb', 'bin', 'mongod.exe'))) {
  log('便携 MongoDB 已就绪（跳过解压）');
} else {
  log('解压便携 MongoDB ...');
  unzip(MONGO_ZIP, path.join(DIST, 'runtime'));
  const mroot = fs.readdirSync(path.join(DIST, 'runtime')).find((n) => n.startsWith('mongodb-win'));
  const mBinSrc = path.join(DIST, 'runtime', mroot, 'bin');
  fs.mkdirSync(path.join(DIST, 'runtime', 'mongodb', 'bin'), { recursive: true });
  for (const f of fs.readdirSync(mBinSrc)) {
    if (!MONGO_KEEP.has(f)) continue;
    fs.copyFileSync(path.join(mBinSrc, f), path.join(DIST, 'runtime', 'mongodb', 'bin', f));
  }
  fs.rmSync(path.join(DIST, 'runtime', mroot), { recursive: true, force: true });
}

// ---------- 4. 后端代码 ----------
log('拷贝后端 ...');
const B = path.join(ROOT, 'backend');
const APPB = path.join(DIST, 'app', 'backend');
fs.mkdirSync(APPB, { recursive: true });

// ★ constants/prompts/schemas 必需（实测漏拷导致后端启动失败 'Cannot find module ../constants/trigram-core'）
for (const d of ['config', 'constants', 'models', 'services', 'routes', 'middleware', 'utils', 'validators', 'prompts', 'schemas']) {
  fs.cpSync(path.join(B, d), path.join(APPB, d), { recursive: true });
}
for (const f of ['server.js', 'package.json']) {
  fs.copyFileSync(path.join(B, f), path.join(APPB, f));
}
// data：只要 default-games.json（世界包/角色卡权威源），其余运行时 JSON 不进包
fs.mkdirSync(path.join(APPB, 'data'), { recursive: true });
fs.copyFileSync(path.join(B, 'data', 'default-games.json'), path.join(APPB, 'data', 'default-games.json'));
// scripts：保留建号与数据脚本（玩家/作者可用）
fs.mkdirSync(path.join(APPB, 'scripts'), { recursive: true });
for (const f of ['create-user.js', 'verify-db-migration.js']) {
  const src = path.join(B, 'scripts', f);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(APPB, 'scripts', f));
}

// node_modules：用 robocopy（Windows 原生·对海量小文件与长路径稳定）
// ★ fs.cpSync 在本机拷贝 backend/node_modules 时多次中断（实测），故改用 robocopy
log('拷贝 node_modules（robocopy · 剔除 dev 包）...');
const NM_SRC = path.join(B, 'node_modules');
const NM_DST = path.join(APPB, 'node_modules');
if (fs.existsSync(path.join(NM_DST, 'express'))) {
  log('  node_modules 已就绪（跳过）');
} else {
  const EXCLUDE = ['mongodb-memory-server', 'mongodb-memory-server-core', 'nodemon', 'jest', 'playwright'];
  const rcArgs = [NM_SRC, NM_DST, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/R:1', '/W:1', '/MT:8'];
  for (const d of EXCLUDE) rcArgs.push('/XD', path.join(NM_SRC, d));
  try {
    execFileSync('robocopy', rcArgs, { stdio: 'ignore' });
  } catch (e) {
    if (typeof e.status !== 'number' || e.status >= 8) throw e;  // robocopy 0–7 = 成功
  }
  log(`  已拷贝（含 express: ${fs.existsSync(path.join(NM_DST, 'express'))}）`);
}

// ★打包体检缺口 1（INV-20261114-PACK-AUDIT·2026-11-14）：
//   `gpt-tokenizer` 只装在**仓库根** `node_modules/`，而本脚本只拷 `backend/node_modules/`
//   ⇒ 玩家包里 `promptAssembler.js:11 require('gpt-tokenizer')` 落空（有 try/catch 兜底，不崩）
//   ⇒ **token 估算回退启发式**，长 prompt 截断精度下降。此处从根补拷（该包零依赖·~50MB）。
const GT_SRC = path.join(ROOT, 'node_modules', 'gpt-tokenizer');
const GT_DST = path.join(NM_DST, 'gpt-tokenizer');
if (fs.existsSync(GT_SRC) && !fs.existsSync(GT_DST)) {
  log('  补拷 gpt-tokenizer（根 → 包内 backend/node_modules）...');
  fs.cpSync(GT_SRC, GT_DST, { recursive: true });
}
log(`  gpt-tokenizer 就绪: ${fs.existsSync(GT_DST)}`);

// ---------- 5. 前端 ----------
log('拷贝前端 ...');
fs.cpSync(path.join(ROOT, 'public'), path.join(DIST, 'app', 'public'), { recursive: true });
fs.cpSync(path.join(ROOT, 'js'), path.join(DIST, 'app', 'js'), { recursive: true });
let htmlCount = 0, cssCount = 0;
for (const f of fs.readdirSync(ROOT)) {
  if (f.endsWith('.html')) { fs.copyFileSync(path.join(ROOT, f), path.join(DIST, 'app', f)); htmlCount++; }
  else if (f.endsWith('.css')) { fs.copyFileSync(path.join(ROOT, f), path.join(DIST, 'app', f)); cssCount++; }
}
log(`  页面 ${htmlCount} · 样式 ${cssCount}`);

// ---------- 6. 运行时配置 ----------
log('写运行时配置 ...');
const env = [
  '# 大荒九丘 · 体验版 运行时配置（本机专用）',
  'PORT=3000',
  'NODE_ENV=production',
  'MONGODB_URI=mongodb://127.0.0.1:27017/galgame',
  `JWT_SECRET=${require('crypto').randomBytes(48).toString('base64url')}`,
  'JWT_EXPIRES_IN=30d',
  'ALLOW_REGISTRATION=true',
  '',
  '# ── AI 对话（内置限额测试密钥·正式 key 请在游戏内设置中填写你自己的）──',
  `MIMO_API_URL=${process.env.PACK_MIMO_URL || 'https://api.xiaomimimo.com/v1'}`,
  `MIMO_API_KEY=${process.env.PACK_MIMO_KEY || ''}`,
  ''
].join('\r\n');
fs.writeFileSync(path.join(APPB, '.env'), env, 'utf8');

// ---------- 7. 入口脚本与说明 ----------
log('拷贝入口脚本 ...');
for (const f of ['启动游戏.bat', '停止游戏.bat', '说明.txt']) {
  fs.copyFileSync(path.join(__dirname, f), path.join(DIST, f));
}
fs.mkdirSync(path.join(DIST, 'data', 'db'), { recursive: true });
fs.mkdirSync(path.join(DIST, 'data', 'logs'), { recursive: true });

// ---------- 8. 体积统计 ----------
const r = sizeMB(path.join(DIST, 'runtime'));
const a = sizeMB(path.join(DIST, 'app'));
const nb = sizeMB(path.join(APPB, 'node_modules'));
console.log('\n── 组装完成 ──');
console.log(`  runtime : ${r} MB`);
console.log(`  app     : ${a} MB（其中 node_modules ${nb} MB）`);
console.log(`  合计    : ${(Number(r) + Number(a)).toFixed(1)} MB`);
console.log(`  目录    : ${DIST}`);
