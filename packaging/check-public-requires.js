/** 公开仓机械锚：所有相对 require/import 必须能解析到随仓文件。 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const SKIP = new Set(['.git', 'node_modules', 'test-results', 'coverage', 'logs']);
function files(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files(full, out);
    else if (/\.(?:js|cjs|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}
function stripComments(text) {
  let out = ''; let state = 'code'; let quote = ''; let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]; const n = text[i + 1];
    if (state === 'line') { if (c === '\n') { state = 'code'; out += c; } continue; }
    if (state === 'block') { if (c === '*' && n === '/') { state = 'code'; i++; } else if (c === '\n') out += c; continue; }
    if (state === 'string') {
      out += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === quote) state = 'code';
      continue;
    }
    if (c === '/' && n === '/') { state = 'line'; i++; continue; }
    if (c === '/' && n === '*') { state = 'block'; i++; continue; }
    if (c === '\'' || c === '"' || c === '`') { state = 'string'; quote = c; out += c; continue; }
    out += c;
  }
  return out;
}
function resolveSource(file, specifier) {
  const clean = specifier.split(/[?#]/)[0];
  const target = path.resolve(path.dirname(file), clean);
  if (target.includes(`${path.sep}node_modules${path.sep}`)) return { installTime: true, exists: true };
  const candidates = [target, `${target}.js`, `${target}.cjs`, `${target}.mjs`, `${target}.json`, path.join(target, 'index.js'), path.join(target, 'index.json')];
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    const pkg = path.join(target, 'package.json');
    if (fs.existsSync(pkg)) { const main = JSON.parse(fs.readFileSync(pkg, 'utf8')).main; if (main) candidates.push(path.resolve(target, main)); }
  }
  return { installTime: false, exists: candidates.some(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile()) };
}
const patterns = [
  /\brequire\s*\(\s*(['"])([^'"]+)\1/g,
  /\bimport\s*\(\s*(['"])([^'"]+)\1/g,
  /\b(?:import|export)\s+(?:[^'"]*?\s+from\s*)?(['"])([^'"]+)\1/g,
];
const missing = []; let references = 0; let installTime = 0;
const all = files(ROOT);
for (const file of all) {
  const text = stripComments(fs.readFileSync(file, 'utf8'));
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const specifier = match[2];
      if (!specifier || !specifier.startsWith('.')) continue;
      references++;
      const result = resolveSource(file, specifier);
      if (result.installTime) installTime++;
      if (!result.exists) missing.push({ file: path.relative(ROOT, file), specifier });
    }
  }
}
const report = { ok: missing.length === 0, files: all.length, references, installTime, missing };
console.log(JSON.stringify(report, null, 2));
if (missing.length) process.exitCode = 1;
