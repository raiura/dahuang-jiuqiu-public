/**
 * DIST-0 W1 · 故事包契约与只读 dry-run。
 * 不整库dump；默认拒绝玩家数据、档绑定、非模板珠与精确密钥字段。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { projectStoryDocument, buildDistributionContext } = require('./story-distribution-fields');
const { EJSON } = require('../../backend/node_modules/bson');

const SECRET_KEY_RX = /^(?:api[_-]?key|secret|password|access[_-]?token|refresh[_-]?token|jwt[_-]?secret)$/i;
const TEST_ID_RX = /^(?:td20|test|tmp_)|(?:^|_)tmp_/i;
const WORLD_COLLECTIONS = ['games','characters','scenes','worldbookentries','calendarconfigs','characterschedules','gallery-v2','objects','factions'];

function sha256(text) { return crypto.createHash('sha256').update(text).digest('hex'); }
function asId(value) { return value == null ? '' : String(value); }
function hasTestIdentity(doc) {
  return ['_id','sceneId','characterId','gameId','entryId'].some(k => TEST_ID_RX.test(asId(doc?.[k])));
}
function stableNormalize(value) {
  if (value == null || typeof value !== 'object') return value;
  if (value._bsontype || value instanceof Date || Buffer.isBuffer(value)) return value;
  if (Array.isArray(value)) return value.map(stableNormalize);
  const out = {};
  for (const key of Object.keys(value).sort()) out[key] = stableNormalize(value[key]);
  return out;
}
function docLine(doc) { return EJSON.stringify(stableNormalize(doc), { relaxed: false }); }

function findSensitivePaths(value, base = '', hits = []) {
  if (!value || typeof value !== 'object') return hits;
  for (const [key, child] of Object.entries(value)) {
    const next = base ? `${base}.${key}` : key;
    if (SECRET_KEY_RX.test(key)) hits.push(next);
    if (child && typeof child === 'object') findSensitivePaths(child, next, hits);
  }
  return hits;
}

function redactDocumentSecrets(value, base = '', hits = []) {
  if (!value || typeof value !== 'object' || value._bsontype || value instanceof Date || Buffer.isBuffer(value)) return { doc: value, paths: hits };
  if (Array.isArray(value)) {
    const out = value.map((child, i) => redactDocumentSecrets(child, `${base}[${i}]`, hits).doc);
    return { doc: out, paths: hits };
  }
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    const next = base ? `${base}.${key}` : key;
    if (SECRET_KEY_RX.test(key)) { hits.push(next); continue; }
    out[key] = redactDocumentSecrets(child, next, hits).doc;
  }
  return { doc: out, paths: hits };
}

function prepareSource(source, ObjectId) {
  if (!source || source.format !== 'dhjq-story-source' || !source.gameId || !source.storyId || !source.storyVersion) {
    throw new Error('故事source缺少format/storyId/storyVersion/gameId');
  }
  if (!Array.isArray(source.worldbookEntryIds) || !source.worldbookEntryIds.length) throw new Error('worldbookEntryIds必须显式allowlist');
  if (!Array.isArray(source.settingIds)) throw new Error('settingIds必须是数组（可为空）');
  if (source.excludedGalleryIds !== undefined && !Array.isArray(source.excludedGalleryIds)) throw new Error('excludedGalleryIds必须是数组');
  const toObjectId = (id) => {
    if (ObjectId && ObjectId.isValid(id)) return [id, new ObjectId(id)];
    return [id];
  };
  return {
    ...source,
    worldbookEntryObjectIds: source.worldbookEntryIds.flatMap(toObjectId),
    settingObjectIds: (source.settingIds || []).flatMap(toObjectId),
  };
}

function collectionPlan(source) {
  const gameId = source.gameId;
  return [
    ...WORLD_COLLECTIONS.map((name) => {
      let query;
      if (name === 'games') query = { _id: gameId };
      else if (name === 'worldbookentries') query = { _id: { $in: source.worldbookEntryObjectIds } };
      else if (name === 'settings') query = { _id: { $in: source.settingObjectIds } };
      else if (name === 'characterschedules') query = { gameId, saveId: null };
      else query = { gameId };
      return { name, group: 'world', query, path: `world/${name}.jsonl` };
    }),
    { name: 'chronicle-v2', group: 'narrative', query: { gameId, saveId: '__template__' }, path: 'narrative/chronicle-v2.template.jsonl' },
  ];
}

function validateDocument(plan, doc, source) {
  if (!doc || hasTestIdentity(doc)) throw new Error(`${plan.name}: 测试身份或空文档被拒绝`);
  if (plan.name === 'games' && asId(doc._id) !== source.gameId) throw new Error('games: _id与canonical gameId不符');
  if (plan.name === 'characterschedules' && doc.saveId != null) throw new Error('characterschedules: save-bound日程被拒绝');
  if (plan.name === 'chronicle-v2' && (doc.saveId !== '__template__' || doc.gameId !== source.gameId)) throw new Error('chronicle-v2: 非本故事模板珠被拒绝');
  if (plan.name === 'worldbookentries' && !source.worldbookEntryIds.includes(asId(doc._id))) throw new Error('worldbookentries: 非allowlist条目被拒绝');
  if (plan.name === 'settings' && !source.settingIds.includes(asId(doc._id))) throw new Error('settings: 非allowlist设置被拒绝');
  const secrets = findSensitivePaths(doc);
  if (secrets.length) {
    const err = new Error(`${plan.name}: 精确敏感字段命中，导出中止: ${secrets.slice(0, 12).join(', ')}`);
    err.code = 'STORY_SECRET';
    err.paths = secrets;
    throw err;
  }
}

async function exportStoryDryRun({ db, source, now = new Date(), redactSecrets = false, outputDir = null }) {
  if (!db || typeof db.collection !== 'function') throw new Error('exportStoryDryRun需要db');
  const plans = collectionPlan(source);
  const files = [];
  const redactions = [];
  const excludedTestDocs = [];
  const excludedNonBookDocs = [];
  const excludedByConfig = [];
  const droppedFields = [];
  const unmappedFields = [];
  const rebuiltFields = [];
  const referenceChecks = { checked: 0, resolved: 0, unresolved: [], dropped: [] };
  const distributionContext = await buildDistributionContext({ db, source, isExcluded: (name, doc) => {
    if (hasTestIdentity(doc)) return true;
    if (name === 'chronicle-v2' && doc.ownerType === 'character' && !String(doc.ownerId || '').startsWith('char_')) return true;
    return false;
  } });
  let createdOutput = false;
  const outputPath = outputDir ? path.resolve(outputDir) : null;
  if (outputPath) {
    if (fs.existsSync(outputPath)) throw new Error(`输出目录已存在，拒绝覆盖: ${outputPath}`);
    fs.mkdirSync(outputPath, { recursive: true });
    createdOutput = true;
  }
  const streams = new Map();
  try {
  for (const plan of plans) {
    const hash = crypto.createHash('sha256');
    let count = 0;
    let bytes = 0;
    const cursor = db.collection(plan.name).find(plan.query).sort({ _id: 1 });
    let stream = null;
    if (outputPath) {
      const filePath = path.join(outputPath, plan.path);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      stream = fs.createWriteStream(filePath, { flags: 'wx' });
      streams.set(plan.path, stream);
    }
    for await (const doc of cursor) {
      const redacted = redactSecrets ? redactDocumentSecrets(doc) : { doc, paths: [] };
      if (redacted.paths.length) redactions.push({ collection: plan.name, paths: redacted.paths });
      if (hasTestIdentity(redacted.doc)) { excludedTestDocs.push({ collection: plan.name, id: String(redacted.doc._id || redacted.doc.characterId || redacted.doc.sceneId || redacted.doc.entryId || '') }); continue; }
      if (plan.name === 'gallery-v2' && (source.excludedGalleryIds || []).some(id => String(id) === asId(redacted.doc._id))) {
        excludedByConfig.push({ collection: plan.name, id: asId(redacted.doc._id), reason: 'explicit public-story exclusion' });
        continue;
      }
      if (plan.name === 'characterschedules' && !redacted.doc.characterId) throw new Error('characterschedules: characterId为空');
      if (plan.name === 'characterschedules' && !String(redacted.doc.characterId || '').startsWith('char_')) {
        excludedNonBookDocs.push({ collection: plan.name, id: String(redacted.doc._id || ''), characterId: String(redacted.doc.characterId || ''), reason: 'non-book character id' });
        continue;
      }
      if (plan.name === 'chronicle-v2' && redacted.doc.ownerType === 'character' && !String(redacted.doc.ownerId || '').startsWith('char_')) {
        excludedNonBookDocs.push({ collection: plan.name, id: String(redacted.doc._id || ''), characterId: String(redacted.doc.ownerId || ''), reason: 'non-book character owner' });
        continue;
      }
      validateDocument(plan, redacted.doc, source);
      const projected = projectStoryDocument(plan, redacted.doc, distributionContext);
      if (projected.droppedFields.length) droppedFields.push({ collection: plan.name, fields: projected.droppedFields });
      if (projected.unmappedFields.length) unmappedFields.push({ collection: plan.name, fields: projected.unmappedFields });
      if (projected.rebuiltFields.length) rebuiltFields.push({ collection: plan.name, fields: projected.rebuiltFields });
      referenceChecks.checked += projected.referenceChecks.checked;
      referenceChecks.resolved += projected.referenceChecks.resolved;
      referenceChecks.unresolved.push(...projected.referenceChecks.unresolved);
      referenceChecks.dropped.push(...projected.referenceChecks.dropped);
      const line = docLine(projected.doc) + '\n';
      if (stream && !stream.write(line)) await new Promise((resolve, reject) => {
        const onError = (error) => { stream.off('drain', onDrain); reject(error); };
        const onDrain = () => { stream.off('error', onError); resolve(); };
        stream.once('error', onError);
        stream.once('drain', onDrain);
      });
      hash.update(line);
      bytes += Buffer.byteLength(line);
      count += 1;
    }
    files.push({ path: plan.path, collection: plan.name, group: plan.group, count, bytes, sha256: hash.digest('hex') });
  }
  const manifest = {
    format: 'dhjq-story-pack',
    schemaVersion: 1,
    storyId: source.storyId,
    storyVersion: source.storyVersion,
    gameId: source.gameId,
    minAppVersion: source.minAppVersion,
    exportedAt: now.toISOString(),
    sourceConfigSha256: sha256(docLine(source)),
    files,
    contentHash: sha256(files.map(f => `${f.path}:${f.sha256}`).join('\n')),
    redactions,
    excludedTestDocs,
    excludedNonBookDocs,
    excludedByConfig,
    droppedFields,
    unmappedFields,
    rebuiltFields,
    referenceChecks,
    exclusions: ['users','usercharacters','usersaves','useraiconfigs','usersettings','save-bound schedules','non-template chronicle-v2','test identities','runtime logs','dotenv','secrets'],
  };
  if (outputPath) {
    await Promise.all([...streams.values()].map(stream => new Promise((resolve, reject) => { stream.end(resolve); stream.once('error', reject); })));
    fs.writeFileSync(path.join(outputPath, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  }
  return { manifest, redactions, counts: Object.fromEntries(files.map(f => [f.collection, f.count])), totalBytes: files.reduce((n, f) => n + f.bytes, 0), outputDir: outputPath };
  } catch (error) {
    if (createdOutput) fs.rmSync(outputPath, { recursive: true, force: true });
    throw error;
  }
}

module.exports = {
  SECRET_KEY_RX, WORLD_COLLECTIONS, sha256, stableNormalize, docLine, findSensitivePaths, hasTestIdentity,
  prepareSource, collectionPlan, validateDocument, exportStoryDryRun, redactDocumentSecrets, projectStoryDocument, buildDistributionContext,
};
