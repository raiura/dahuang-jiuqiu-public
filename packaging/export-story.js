/**
 * DIST-0 W1：只读作者库并输出故事包manifest/dry-run摘要，不写正式包。
 */
const fs = require('fs');
const path = require('path');
const mongoose = require('../backend/node_modules/mongoose');
const dotenv = require('../backend/node_modules/dotenv');
dotenv.config({ path: path.join(__dirname, '..', 'backend', '.env') });
const { prepareSource, exportStoryDryRun } = require('./lib/story-pack');


function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const write = process.argv.includes('--write');
const out = arg('--out', null);
if (write && !out) {
  console.error('--write 必须同时指定 --out <新目录>');
  process.exit(2);
}
if (out) {
  const resolved = path.resolve(process.cwd(), out);
  const allowed = [path.resolve(process.cwd(), 'test-results'), path.resolve(process.cwd(), 'dist')];
  if (!allowed.some(base => resolved === base || resolved.startsWith(base + path.sep))) {
    console.error('--out 只能位于 test-results 或 dist 内');
    process.exit(2);
  }
}

async function main() {
  const sourcePath = path.resolve(process.cwd(), arg('--source', 'packaging/story-sources/dahuang-jiuqiu-v3.json'));
  const raw = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
  if (arg('--story-version', null)) raw.storyVersion = arg('--story-version', null);
  const source = prepareSource(raw, mongoose.Types.ObjectId);
  const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/galgame';
  await mongoose.connect(uri, { autoIndex: false, serverSelectionTimeoutMS: 5000 });
  try {
    const result = await exportStoryDryRun({ db: mongoose.connection.db, source, redactSecrets: process.argv.includes('--redact-secrets'), outputDir: write ? out : null });
    const ref = result.manifest.referenceChecks || {};
    const droppedSample = (ref.dropped || []).slice(0, 20);
    const refSummary = { checked: ref.checked || 0, resolved: ref.resolved || 0, unresolved: ref.unresolved || [], droppedCount: (ref.dropped || []).length, droppedSample };
    const sample = (arr, n = 10) => Array.isArray(arr) ? arr.slice(0, n) : [];
    console.log('___STORY_JSON_BEGIN___');
    console.log(JSON.stringify({ dryRun: !write, gameId: source.gameId, storyVersion: source.storyVersion, counts: result.counts, totalBytes: result.totalBytes, contentHash: result.manifest.contentHash, redactions: result.redactions, droppedFieldsCount: (result.manifest.droppedFields || []).length, droppedFieldsSample: sample(result.manifest.droppedFields), unmappedFieldsCount: (result.manifest.unmappedFields || []).length, unmappedFieldsSample: sample(result.manifest.unmappedFields), rebuiltFieldsCount: (result.manifest.rebuiltFields || []).length, rebuiltFieldsSample: sample(result.manifest.rebuiltFields), referenceChecks: refSummary, excludedTestDocs: result.manifest.excludedTestDocs, excludedNonBookDocsCount: (result.manifest.excludedNonBookDocs || []).length, excludedNonBookDocsSample: sample(result.manifest.excludedNonBookDocs), excludedByConfig: result.manifest.excludedByConfig, outputDir: result.outputDir, files: result.manifest.files }, null, 2));
    console.log('___STORY_JSON_END___');
  } finally {
    await mongoose.disconnect();
  }
}
main().catch((err) => { console.error(`[StoryExport] ${err.message}`); process.exitCode = 1; });
