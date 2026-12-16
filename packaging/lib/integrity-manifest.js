/** DIST-5 · SHA256完整性清单；不是数字签名。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
function sha256File(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function listFiles(root, current = root, out = []) {
  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
    if (entry.name === 'SHA256SUMS.txt' || entry.name === 'integrity.json') continue;
    const full = path.join(current, entry.name);
    if (entry.isDirectory()) listFiles(root, full, out); else out.push(full);
  }
  return out;
}
function buildIntegrityManifest(root) {
  const files = listFiles(root).sort().map(file => ({ path: path.relative(root, file).replace(/\\/g, '/'), bytes: fs.statSync(file).size, sha256: sha256File(file) }));
  const sums = files.map(f => `${f.sha256}  ${f.path}`).join('\n') + '\n';
  fs.writeFileSync(path.join(root, 'SHA256SUMS.txt'), sums, 'utf8');
  const manifest = { format: 'dhjq-integrity', schemaVersion: 1, algorithm: 'sha256', signatureStatus: 'unsigned-local-build', filesHash: crypto.createHash('sha256').update(sums).digest('hex'), files };
  fs.writeFileSync(path.join(root, 'integrity.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}
function verifyIntegrityManifest(root) {
  const sums = fs.readFileSync(path.join(root, 'SHA256SUMS.txt'), 'utf8');
  const rows = sums.split(/\r?\n/).filter(Boolean).map(line => { const m = line.match(/^([0-9a-f]{64})\s+(.+)$/); if (!m) throw new Error('SHA256SUMS格式错误'); return { rel: m[2], hash: m[1] }; });
  const expected = new Map();
  for (const row of rows) {
    if (expected.has(row.rel)) throw new Error(`重复路径: ${row.rel}`);
    expected.set(row.rel, row.hash);
  }
  const rootPath = path.resolve(root);
  for (const rel of expected.keys()) {
    if (path.isAbsolute(rel)) throw new Error(`绝对路径不允许: ${rel}`);
    const absolute = path.resolve(rootPath, rel);
    if (absolute === rootPath || !absolute.startsWith(rootPath + path.sep)) throw new Error(`包外路径不允许: ${rel}`);
  }
  const actualFiles = listFiles(root).map(file => path.relative(root, file).replace(/\\/g, '/'));
  for (const [rel, hash] of expected) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) throw new Error(`缺失文件: ${rel}`);
    if (sha256File(file) !== hash) throw new Error(`hash不符: ${rel}`);
  }
  const extra = actualFiles.filter(rel => !expected.has(rel));
  if (extra.length) throw new Error(`存在未登记文件: ${extra.slice(0, 5).join(',')}`);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'integrity.json'), 'utf8'));
  const expectedHash = crypto.createHash('sha256').update(sums).digest('hex');
  if (manifest.filesHash !== expectedHash) throw new Error('integrity.filesHash不符');
  return { ok: true, files: expected.size, filesHash: expectedHash };
}
module.exports = { buildIntegrityManifest, verifyIntegrityManifest, sha256File };
