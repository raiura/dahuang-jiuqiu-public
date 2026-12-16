/** DIST-5 · 公开内容与资源审查：秘密/测试身份/路径/资源闭合。 */
const fs = require('fs');
const path = require('path');
const { isResourceField, isAssetUrl } = require('./resource-fields');

const DEFAULT_POLICY = {
  secretKeys: ['apikey', 'api_key', 'api-key', 'password', 'secret', 'jwtsecret', 'jwt_secret', 'accesstoken', 'access_token', 'refreshtoken', 'refresh_token', 'authorization', 'client_secret', 'private_key'],
  forbiddenIdPatterns: ['^char_tmp_', '^td20', '^test', '^tmp_', '_tmp_'],
  allowExternalResources: false,
};
function finding(kind, severity, collection, docId, field, value, extra = {}) {
  const text = kind === 'secret-key' ? '[redacted]' : String(value == null ? '' : value).slice(0, 160);
  return { kind, severity, collection, docId, path: field, snippet: text, ...extra };
}
function isIdField(key) { return /(?:^id$|_id$|Id$|sceneId$|characterId$|entryId$|ownerId$)/i.test(key || ''); }
function scanValue(value, key, fieldPath, doc, collection, out, policy, publicDir, rootDir) {
  if (value == null) return;
  const keyLower = String(key || '').toLowerCase();
  if (policy.secretKeys.includes(keyLower) && String(value).length > 0) out.push(finding('secret-key', 'error', collection, doc._id || doc.entryId || doc.sceneId || '', fieldPath, value));
  if (typeof value !== 'string') return;
  const docId = doc._id || doc.entryId || doc.sceneId || '';
  if (isIdField(key)) {
    for (const pattern of policy.forbiddenIdPatterns) if (new RegExp(pattern, 'i').test(value)) out.push(finding('test-identity', 'error', collection, docId, fieldPath, value));
    if (/^mem_/i.test(value) && doc.ownerType !== 'playerCharacter') out.push(finding('non-template-identity', 'error', collection, docId, fieldPath, value));
  }
  if (/(?:^|[\s=:'"(])[A-Za-z]:[\\/]|(?:^|[\s=:'"(])\/(?:Users|home)\//.test(value)) out.push(finding('absolute-local-path', 'error', collection, docId, fieldPath, value));
  if (/https?:\/\/[^\s"'<>]+/i.test(value) || /^\/\//.test(value)) out.push(finding('external-resource', policy.allowExternalResources ? 'warning' : 'error', collection, docId, fieldPath, value));
  if (collection === 'gallery-v2' && key === 'url' && publicDir && !/^https?:\/\//i.test(value)) {
    const candidates = [path.isAbsolute(value) ? value : null, rootDir ? path.resolve(rootDir, value.replace(/^[/\\]+/, '')) : null, path.join(publicDir, value.replace(/^[/\\]+/, ''))].filter(Boolean);
    if (!candidates.some(candidate => fs.existsSync(candidate))) out.push(finding('missing-resource', 'error', collection, docId, fieldPath, value, { resolved: candidates }));
  }
}
function walk(value, key, fieldPath, doc, collection, out, policy, publicDir, rootDir) {
  scanValue(value, key, fieldPath, doc, collection, out, policy, publicDir, rootDir);
  if (Array.isArray(value)) value.forEach((v, i) => walk(v, key, `${fieldPath}[${i}]`, doc, collection, out, policy, publicDir, rootDir));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, k, fieldPath ? `${fieldPath}.${k}` : k, doc, collection, out, policy, publicDir, rootDir);
}
function scanStoryPack({ packDir, publicDir, rootDir, policy = DEFAULT_POLICY }) {
  const manifest = JSON.parse(fs.readFileSync(path.join(packDir, 'manifest.json'), 'utf8'));
  const out = [];
  for (const file of manifest.files || []) {
    const text = fs.readFileSync(path.join(packDir, file.path), 'utf8');
    for (const line of text.split(/\r?\n/).filter(Boolean)) {
      const doc = JSON.parse(line);
      walk(doc, '', '', doc, file.collection, out, policy, publicDir, rootDir);
    }
  }
  return out;
}
function listFiles(root, current = root, out = []) {
  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
    const full = path.join(current, entry.name);
    if (entry.isDirectory()) listFiles(root, full, out); else out.push(full);
  }
  return out;
}
function localRefs(text) {
  const refs = [];
  for (const match of text.matchAll(/(?:src|href)=["']([^"']+)["']/gi)) refs.push(match[1]);
  for (const match of text.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/gi)) refs.push(match[1]);
  return refs.filter(ref => /\.(?:html?|css|js|png|jpe?g|webp|gif|svg|ico|woff2?)(?:[?#].*)?$/i.test(ref));
}
function scanPublicAssets({ publicDir, rootDir, policy = DEFAULT_POLICY }) {
  const files = [...listFiles(publicDir)];
  if (rootDir) for (const file of fs.readdirSync(rootDir)) if (file.endsWith('.html')) files.push(path.join(rootDir, file));
  const out = [];
  for (const file of files) {
    const base = path.basename(file).toLowerCase();
    if (['.env', 'local.env', '.pem', '.key', '.p12', '.pfx'].includes(base)) out.push(finding('sensitive-file', 'error', 'public', base, file, file));
    if (!/\.(?:html|css)$/i.test(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (text.includes('LOGO 待补')) out.push(finding('logo-placeholder', 'warning', 'public', path.basename(file), 'brand', '大荒九丘 · LOGO 待补'));
    for (const ref of localRefs(text)) {
      if (/^\/\//.test(ref)) { out.push(finding('external-resource', 'error', 'public', path.basename(file), 'resource', ref)); continue; }
      if (/^(?:https?:|data:|#|javascript:|mailto:)/i.test(ref)) continue;
      const clean = ref.split(/[?#]/)[0];
      if (!clean || clean.includes('${')) continue;
      const candidates = [path.resolve(path.dirname(file), clean), rootDir ? path.resolve(rootDir, clean.replace(/^[/\\]+/, '')) : null, path.resolve(publicDir, clean.replace(/^[/\\]+/, ''))].filter(Boolean);
      if (!candidates.some(candidate => fs.existsSync(candidate))) out.push(finding('missing-public-reference', 'error', 'public', path.basename(file), 'resource', ref));
    }
  }
  return out;
}
function auditPortablePackage({ packDir, publicDir, rootDir, policy = DEFAULT_POLICY }) {
  const findings = [...scanStoryPack({ packDir, publicDir, rootDir, policy }), ...scanPublicAssets({ publicDir, rootDir, policy })];
  return { ok: findings.every(f => f.severity !== 'error'), findings, errors: findings.filter(f => f.severity === 'error'), warnings: findings.filter(f => f.severity === 'warning'), policy };
}
module.exports = { auditPortablePackage, scanStoryPack, scanPublicAssets, DEFAULT_POLICY };
