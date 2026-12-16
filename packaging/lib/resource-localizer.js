/** DIST-5 · 外部资源本地化：下载、留存来源、改写URL并重算manifest。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { isResourceField, isAssetUrl } = require('./resource-fields');
const EXTERNAL = /^https?:\/\//i;
function hashText(text) { return crypto.createHash('sha256').update(text).digest('hex'); }
function hashBuffer(buffer) { return crypto.createHash('sha256').update(buffer).digest('hex'); }
function extensionFor(url, contentType) {
  const byType = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/svg+xml': '.svg', 'text/html': '.html', 'application/json': '.json', 'text/plain': '.txt', 'application/pdf': '.pdf', 'video/mp4': '.mp4', 'audio/mpeg': '.mp3' };
  if (byType[contentType]) return byType[contentType];
  const match = new URL(url).pathname.match(/\.(?:png|jpe?g|webp|gif|svg)$/i);
  return match ? match[0].toLowerCase() : '.png';
}
async function downloadOne(url, assetsDir) {
  const cacheDir = process.env.DHJQ_STORY_CACHE || path.join(os.tmpdir(), 'dhjq-story-resource-cache');
  const cacheKey = hashText(url).slice(0, 24);
  const cachedMeta = path.join(cacheDir, `${cacheKey}.json`);
  let cachedInfo = {};
  try { cachedInfo = JSON.parse(fs.readFileSync(cachedMeta, 'utf8')); } catch (_) { /* 无缓存元数据 */ }
  const cachedFile = cachedInfo.filename ? path.join(cacheDir, cachedInfo.filename) : null;
  if (cachedFile && fs.existsSync(cachedFile)) {
    const buffer = fs.readFileSync(cachedFile);
    const filename = cachedInfo.filename;
    const file = path.join(assetsDir, filename);
    fs.copyFileSync(cachedFile, file);
    return { sourceUrl: url, localPath: `assets/story/${filename}`, filename, bytes: buffer.length, sha256: hashBuffer(buffer), contentType: cachedInfo.contentType || '', cacheHit: true };
  }
  let response;
  try { response = await fetch(url, { signal: AbortSignal.timeout(60000), redirect: 'follow' }); }
  catch (error) { throw new Error(`资源请求失败 ${url}: ${error.message}`); }
  if (!response.ok) throw new Error(`资源下载失败 ${response.status}: ${url}`);
  const contentType = String(response.headers.get('content-type') || '').split(';')[0].toLowerCase();
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) throw new Error(`资源为空: ${url}`);
  if (buffer.length > 80 * 1024 * 1024) throw new Error(`资源过大: ${url}`);
  const filename = hashText(url).slice(0, 24) + extensionFor(url, contentType);
  const file = path.join(assetsDir, filename);
  fs.writeFileSync(file, buffer);
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.copyFileSync(file, path.join(cacheDir, filename));
  fs.writeFileSync(path.join(cacheDir, `${cacheKey}.json`), JSON.stringify({ filename, contentType }), 'utf8');
  return { sourceUrl: url, localPath: `assets/story/${filename}`, filename, bytes: buffer.length, sha256: hashBuffer(buffer), contentType };
}
async function downloadWithRetry(url, assetsDir) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try { return await downloadOne(url, assetsDir); }
    catch (error) { lastError = error; if (attempt < 3) await new Promise(resolve => setTimeout(resolve, attempt * 1000)); }
  }
  throw lastError;
}
function collectExternal(value, key, out, replacements = {}) {
  if (typeof value === 'string') for (const match of value.match(/https?:\/\/[^\s"'<>]+/gi) || []) out.add(replacements[match] || match);
  else if (Array.isArray(value)) value.forEach(v => collectExternal(v, key, out, replacements));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) collectExternal(v, k, out, replacements);
}
function rewriteExternal(value, key, byUrl, replacements = {}) {
  if (typeof value === 'string') {
    return value.replace(/https?:\/\/[^\s"'<>]+/gi, match => {
      const sourceValue = replacements[match] || match;
      const record = byUrl.get(sourceValue);
      return record ? `/${record.localPath}` : match;
    });
  }
  if (Array.isArray(value)) return value.map(v => rewriteExternal(v, key, byUrl, replacements));
  if (value && typeof value === 'object') { const out = {}; for (const [k, v] of Object.entries(value)) out[k] = rewriteExternal(v, k, byUrl, replacements); return out; }
  return value;
}
async function localizeStoryResources({ packDir, rootDir, concurrency = 4, replacements = null }) {
  if (!replacements) { try { replacements = JSON.parse(fs.readFileSync(path.join(rootDir, 'packaging', 'resource-replacements.json'), 'utf8')).replacements || {}; } catch (_) { replacements = {}; } }
  const replacementSources = Object.fromEntries(Object.entries(replacements).map(([from, to]) => [to, from]));
  const manifestPath = path.join(packDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const docsByFile = new Map();
  const urls = new Set();
  for (const file of manifest.files || []) {
    const text = fs.readFileSync(path.join(packDir, file.path), 'utf8');
    const docs = text.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    docsByFile.set(file, docs);
    for (const doc of docs) collectExternal(doc, '', urls, replacements);
  }
  const assetsDir = path.join(rootDir, 'assets', 'story');
  fs.mkdirSync(assetsDir, { recursive: true });
  const byUrl = new Map();
  const queue = [...urls].sort();
  let cursor = 0;
  async function worker() {
    while (cursor < queue.length) {
      const index = cursor++;
      const record = await downloadWithRetry(queue[index], assetsDir);
      if (replacementSources[queue[index]]) record.replacedFrom = replacementSources[queue[index]];
      byUrl.set(queue[index], record);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(queue.length, 1)) }, worker));
  for (const [file, docs] of docsByFile) {
    const rewritten = docs.map(doc => rewriteExternal(doc, '', byUrl, replacements));
    const remaining = JSON.stringify(rewritten).match(/https?:\/\/[^\s"'<>]+/gi) || [];
    if (remaining.length) throw new Error(`仍有未本地化外部资源: ${remaining.slice(0, 3).join(',')}`);
    const text = rewritten.map(doc => JSON.stringify(doc)).join('\n') + '\n';
    fs.writeFileSync(path.join(packDir, file.path), text, 'utf8');
    file.bytes = Buffer.byteLength(text);
    file.sha256 = hashText(text);
  }
  manifest.contentHash = hashText(manifest.files.map(file => `${file.path}:${file.sha256}`).join('\n'));
  manifest.resources = { count: byUrl.size, path: 'assets/story/resources.json' };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  const resources = [...byUrl.values()].sort((a, b) => a.sourceUrl.localeCompare(b.sourceUrl));
  fs.writeFileSync(path.join(assetsDir, 'resources.json'), JSON.stringify({ format: 'dhjq-story-resources', schemaVersion: 1, resources }, null, 2), 'utf8');
  return { count: byUrl.size, contentHash: manifest.contentHash, resources };
}
module.exports = { localizeStoryResources };
