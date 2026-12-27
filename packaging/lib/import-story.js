/**
 * DIST-2 · 隔离库故事包导入与升级：先验包、后写入、失败恢复快照。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EJSON } = require('../../backend/node_modules/bson');
const { buildDistributionContext, parentChain } = require('./story-distribution-fields');

const ALLOWED = new Set(['games','characters','scenes','worldbookentries','calendarconfigs','characterschedules','gallery-v2','objects','factions','chronicle-v2']);
function sha256(text) { return crypto.createHash('sha256').update(text).digest('hex'); }
function asId(v) { return v == null ? '' : String(v); }
function testIdentity(doc) { return /^(?:td20|test|tmp_)|(?:^|_)tmp_/i.test(String(doc?._id || doc?.characterId || doc?.sceneId || doc?.entryId || '')); }
function isExcludedForImport(name, doc) {
  if (testIdentity(doc)) return true;
  if (name === 'chronicle-v2' && doc.ownerType === 'character' && !String(doc.ownerId || '').startsWith('char_')) return true;
  return false;
}
function readJsonLines(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const lines = text.split(/\r?\n/).filter(Boolean);
  return lines.map(line => EJSON.parse(line));
}
function assertManifest(manifest, packDir) {
  if (!manifest || manifest.format !== 'dhjq-story-pack' || manifest.schemaVersion !== 1) throw new Error('故事包format/schemaVersion不兼容');
  if (!manifest.storyId || !manifest.storyVersion || !manifest.gameId) throw new Error('故事包缺storyId/storyVersion/gameId');
  if (!Array.isArray(manifest.files) || manifest.files.length !== 10) throw new Error('故事包应为10个集合文件');
  if (manifest.files.some(f => f.collection === 'settings')) throw new Error('settings不得进入故事包');
  if (manifest.referenceChecks?.unresolved?.length) throw new Error(`故事包存在未解析引用: ${manifest.referenceChecks.unresolved.length}`);
  const seen = new Set();
  for (const file of manifest.files) {
    if (!ALLOWED.has(file.collection)) throw new Error(`禁止集合: ${file.collection}`);
    if (seen.has(file.path)) throw new Error(`重复文件路径: ${file.path}`);
    seen.add(file.path);
    const absolute = path.resolve(packDir, file.path);
    if (!absolute.startsWith(path.resolve(packDir) + path.sep)) throw new Error(`越界文件路径: ${file.path}`);
    const text = fs.readFileSync(absolute, 'utf8');
    const lines = text.split(/\r?\n/).filter(Boolean);
    if (lines.length !== file.count) throw new Error(`${file.collection}: count不符 ${lines.length} != ${file.count}`);
    if (Buffer.byteLength(text) !== file.bytes) throw new Error(`${file.collection}: bytes不符`);
    if (sha256(text) !== file.sha256) throw new Error(`${file.collection}: sha256不符`);
  }
  const expectedContentHash = sha256(manifest.files.map(f => `${f.path}:${f.sha256}`).join('\n'));
  if (expectedContentHash !== manifest.contentHash) throw new Error('manifest.contentHash不符');
}
function identityOf(collection, doc) {
  if (collection === 'games') return { _id: doc._id };
  if (collection === 'worldbookentries') return { _id: doc._id };
  if (collection === 'characters') return { _id: doc._id, gameId: doc.gameId };
  if (collection === 'scenes') return { sceneId: doc.sceneId || doc._id, gameId: doc.gameId };
  if (collection === 'calendarconfigs') return { calendarName: doc.calendarName, gameId: doc.gameId };
  if (collection === 'characterschedules') return { _id: doc._id, gameId: doc.gameId };
  if (collection === 'gallery-v2') return { url: doc.url, gameId: doc.gameId };
  if (collection === 'objects') return { objectId: doc.objectId || doc._id, gameId: doc.gameId };
  if (collection === 'factions') return { name: doc.name, gameId: doc.gameId };
  if (collection === 'chronicle-v2') return { entryId: doc.entryId || doc._id, gameId: doc.gameId };
  return { _id: doc._id, gameId: doc.gameId };
}
function businessValueOf(collection, doc) {
  if (collection === 'characters') return doc.characterId || doc._id;
  if (collection === 'scenes') return doc.sceneId || doc._id;
  if (collection === 'objects') return doc.objectId || doc._id;
  if (collection === 'chronicle-v2') return doc.entryId || doc._id;
  if (collection === 'factions') return doc._id;
  if (collection === 'calendarconfigs') return doc.calendarName;
  if (collection === 'characterschedules') return doc._id;
  if (collection === 'gallery-v2') return doc.url;
  return doc._id;
}
function businessFilterOf(collection, doc) {
  const filter = identityOf(collection, doc);
  delete filter.gameId;
  return filter;
}
function businessFieldOf(collection) {
  return { characters: 'characterId', scenes: 'sceneId', objects: 'objectId', 'chronicle-v2': 'entryId', factions: 'name', 'gallery-v2': 'url', calendarconfigs: 'calendarName', characterschedules: '_id' }[collection] || '_id';
}function businessKeyOf(collection, doc) {
  const f = identityOf(collection, doc);
  const keys = Object.keys(f);
  return keys.length ? String(f[keys[0]]) : String(doc._id);
}
function refMap(map, value) { return value == null || value === '' ? value : (map.get(String(value)) || value); }
function mapRefs(collection, sourceDoc, idMaps) {
  const doc = { ...sourceDoc };
  const chars = idMaps.characters, scenes = idMaps.scenes, objects = idMaps.objects, factions = idMaps.factions, chronicle = idMaps['chronicle-v2'];
  if (collection === 'characters') {
    doc.factionId = refMap(factions, doc.factionId);
    if (Array.isArray(doc.relationshipTags)) doc.relationshipTags = doc.relationshipTags.map(tag => ({ ...tag, targetCharId: refMap(chars, tag.targetCharId), yaobianBeadId: refMap(chronicle, tag.yaobianBeadId) }));
  } else if (collection === 'scenes') {
    doc.parentRef = refMap(scenes, doc.parentRef);
    if (Array.isArray(doc.defaultCharacters)) doc.defaultCharacters = doc.defaultCharacters.map(v => refMap(chars, v));
    if (Array.isArray(doc.interactableObjects)) doc.interactableObjects = doc.interactableObjects.map(v => refMap(objects, v));
    if (Array.isArray(doc.adjacentScenes)) doc.adjacentScenes = doc.adjacentScenes.map(v => typeof v === 'string' ? refMap(scenes, v) : { ...v, sceneId: refMap(scenes, v.sceneId) });
  } else if (collection === 'factions') {
    doc.leaderId = refMap(chars, doc.leaderId);
    if (Array.isArray(doc.memberIds)) doc.memberIds = doc.memberIds.map(v => refMap(chars, v));
    doc.headquarters = refMap(scenes, doc.headquarters);
    if (Array.isArray(doc.territory?.nodes)) doc.territory.nodes = doc.territory.nodes.map(n => ({ ...n, sceneId: refMap(scenes, n.sceneId) }));
    if (Array.isArray(doc.relationalFlags)) doc.relationalFlags = doc.relationalFlags.map(f => ({ ...f, targetFactionId: refMap(factions, f.targetFactionId) }));
  } else if (collection === 'objects') {
    doc.defaultSceneId = refMap(scenes, doc.defaultSceneId);
    if (doc.initialOwnerType === 'character') doc.initialOwnerId = refMap(chars, doc.initialOwnerId);
    else if (doc.initialOwnerType === 'faction') doc.initialOwnerId = refMap(factions, doc.initialOwnerId);
  } else if (collection === 'characterschedules') {
    doc.characterId = refMap(chars, doc.characterId);
  } else if (collection === 'gallery-v2' && doc.metadata) {
    doc.metadata = { ...doc.metadata, sourceSceneId: refMap(scenes, doc.metadata.sourceSceneId) };
  } else if (collection === 'chronicle-v2') {
    const map = { character: chars, faction: factions, scene: scenes, object: objects }[doc.ownerType];
    if (map) doc.ownerId = refMap(map, doc.ownerId);
  }
  return doc;
}
function compareVersions(a, b) {
  const pa = String(a).split(/[.\-]/).map(x => Number(x) || 0);
  const pb = String(b).split(/[.\-]/).map(x => Number(x) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}
function readInstall(installManifestPath) {
  try { return JSON.parse(fs.readFileSync(installManifestPath, 'utf8')); } catch (_) { return null; }
}
async function snapshot(db, collections) {
  const out = {};
  for (const name of collections) out[name] = await db.collection(name).find({}).toArray();
  return out;
}
async function restore(db, snap) {
  for (const [name, docs] of Object.entries(snap)) {
    await db.collection(name).deleteMany({});
    if (docs.length) await db.collection(name).insertMany(docs);
  }
}
async function buildIdMaps(db, gameId) {
  const maps = { characters: new Map(), scenes: new Map(), objects: new Map(), factions: new Map(), 'chronicle-v2': new Map(), characterschedules: new Map(), 'gallery-v2': new Map(), calendarconfigs: new Map() };
  for (const name of ['characters','scenes','objects','factions','characterschedules','gallery-v2','calendarconfigs','chronicle-v2']) {
    for (const doc of await db.collection(name).find({ gameId }).toArray()) {
      const key = businessKeyOf(name, doc);
      if (key) {
        const value = businessValueOf(name, doc);
        maps[name].set(key, value);
        const suffix = `__${gameId}`;
        if (key.endsWith(suffix)) maps[name].set(key.slice(0, -suffix.length), value);
      }
    }
  }
  return maps;
}
async function upsert(db, collection, sourceDoc, idMaps) {
  let doc = mapRefs(collection, sourceDoc, idMaps);
  const ownMapped = idMaps[collection]?.get(businessKeyOf(collection, sourceDoc));
  if (ownMapped) {
    if (collection === 'characters' || collection === 'characterschedules') doc._id = ownMapped;
    if (collection === 'characters' && (sourceDoc.characterId != null || doc.characterId != null)) doc.characterId = ownMapped;
    else if (collection === 'scenes') doc.sceneId = ownMapped;
    else if (collection === 'objects') doc.objectId = ownMapped;
    else if (collection === 'chronicle-v2') doc.entryId = ownMapped;
  }
  const filter = identityOf(collection, doc);
  const existing = await db.collection(collection).findOne(filter);
  if (existing) {
    await db.collection(collection).updateOne(filter, { $set: { ...doc, _id: existing._id } });
    idMaps[collection]?.set(businessKeyOf(collection, sourceDoc), businessValueOf(collection, { ...doc, _id: existing._id }));
    return existing._id;
  }
  // ★2026-12-27 轻量包升级锚：gallery-v2 的导入身份是 {url,gameId}。旧包存本地路径，轻量包把图位
  //   URL 还原为 PicGo 外链后，同 _id 的旧图位按 URL 查不到，insert 会撞 _id（如 bg_dahuang）。
  //   同游戏同 _id 存在时按 _id 更新该图位；只修图库 URL 迁移，不放宽其他集合的业务身份。
  if (collection === 'gallery-v2') {
    const existingById = await db.collection(collection).findOne({ _id: doc._id, gameId: doc.gameId });
    if (existingById) {
      await db.collection(collection).updateOne({ _id: existingById._id, gameId: doc.gameId }, { $set: { ...doc, _id: existingById._id } });
      idMaps[collection]?.set(businessKeyOf(collection, sourceDoc), businessValueOf(collection, { ...doc, _id: existingById._id }));
      return existingById._id;
    }
  }
  if (collection !== 'worldbookentries') {
    const sameBusiness = await db.collection(collection).findOne(businessFilterOf(collection, doc));
    if (sameBusiness && sameBusiness.gameId !== doc.gameId) {
      const baseId = businessKeyOf(collection, doc);
      const newId = `${baseId}__${doc.gameId}`;
      if (!['factions','calendarconfigs','gallery-v2'].includes(collection)) doc[businessFieldOf(collection)] = newId;
      doc._id = newId;
      idMaps[collection]?.set(baseId, newId);
      doc = mapRefs(collection, doc, idMaps);
    }
  }
  await db.collection(collection).insertOne(doc);
  idMaps[collection]?.set(businessKeyOf(collection, sourceDoc), businessValueOf(collection, doc));
  return doc._id;
}async function remapExistingDocs(db, gameId, idMaps) {
  for (const name of ['characters','scenes','objects','factions','characterschedules','gallery-v2','chronicle-v2']) {
    const docs = await db.collection(name).find({ gameId }).toArray();
    for (const doc of docs) {
      const mapped = mapRefs(name, doc, idMaps);
      await db.collection(name).updateOne({ _id: doc._id }, { $set: mapped });
    }
  }
}
async function assertImportedReferences(db, gameId) {
  const context = await buildDistributionContext({ db, source: { gameId }, isExcluded: isExcludedForImport });
  const scenes = await db.collection('scenes').find({ gameId }).toArray();
  for (const scene of scenes) parentChain(scene, context.scenesById);
  for (const scene of scenes) {
    for (const adjacent of scene.adjacentScenes || []) {
      const id = asId(adjacent?.sceneId || adjacent);
      if (id && !context.scenesById.has(id)) throw new Error(`导入后邻接场景缺失: ${id}`);
    }
  }
  for (const character of await db.collection('characters').find({ gameId }).toArray()) {
    for (const tag of character.relationshipTags || []) {
      if (tag.yaobianBeadId && !context.chronicleByEntryId.has(asId(tag.yaobianBeadId))) throw new Error(`导入后角色珠引用缺失: ${tag.yaobianBeadId}`);
    }
  }
  for (const faction of await db.collection('factions').find({ gameId }).toArray()) {
    if (faction.headquarters && !context.scenesById.has(asId(faction.headquarters))) throw new Error(`导入后势力总坛缺失: ${faction.headquarters}`);
    for (const node of faction.territory?.nodes || []) if (node.sceneId && !context.scenesById.has(asId(node.sceneId))) throw new Error(`导入后领地场景缺失: ${node.sceneId}`);
  }
}
async function importStoryPack({ db, packDir, installManifestPath = path.join(packDir, 'story-install.json'), mode = 'first' }) {
  if (!db || typeof db.collection !== 'function') throw new Error('importStoryPack需要db');
  const manifest = JSON.parse(fs.readFileSync(path.join(packDir, 'manifest.json'), 'utf8'));
  assertManifest(manifest, packDir);
  const previous = readInstall(installManifestPath);
  if (previous && previous.gameId !== manifest.gameId) throw new Error('安装目录属于其他gameId，禁止串书');
  if (mode === 'first') {
    if (previous && compareVersions(previous.storyVersion, manifest.storyVersion) === 0) return { skipped: true, reason: 'already-installed', manifest: previous };
    if (previous) throw new Error('该故事已有其他版本，请改用upgrade');
    if (await db.collection('games').countDocuments({ _id: manifest.gameId })) throw new Error('首装要求该gameId尚未存在，请改用upgrade');
  } else if (mode === 'upgrade') {
    if (!previous) throw new Error('upgrade要求已有安装manifest');
    if (compareVersions(previous.storyVersion, manifest.storyVersion) >= 0) return { skipped: true, reason: 'already-current-or-newer', manifest: previous };
  } else throw new Error(`未知导入模式: ${mode}`);

  const collections = manifest.files.map(f => f.collection);
  const idMaps = await buildIdMaps(db, manifest.gameId);
  const before = await snapshot(db, collections);
  const beforeRuntime = {
    usersaves: await db.collection('usersaves').countDocuments({}),
    nonTemplateBeads: await db.collection('chronicle-v2').countDocuments({ saveId: { $ne: '__template__' } }),
    saveBoundSchedules: await db.collection('characterschedules').countDocuments({ saveId: { $ne: null } }),
  };
  try {
    for (const file of manifest.files) {
      const docs = readJsonLines(path.resolve(packDir, file.path));
      const orderedDocs = file.collection === 'scenes'
        ? [...docs].sort((a, b) => (a.depth || String(a.sceneId || '').split('/').length) - (b.depth || String(b.sceneId || '').split('/').length))
        : docs;
      for (const doc of orderedDocs) {
        if (isExcludedForImport(file.collection, doc)) continue;
        await upsert(db, file.collection, doc, idMaps);
      }
    }
    await remapExistingDocs(db, manifest.gameId, idMaps);
    await assertImportedReferences(db, manifest.gameId);
    const afterRuntime = {
      usersaves: await db.collection('usersaves').countDocuments({}),
      nonTemplateBeads: await db.collection('chronicle-v2').countDocuments({ saveId: { $ne: '__template__' } }),
      saveBoundSchedules: await db.collection('characterschedules').countDocuments({ saveId: { $ne: null } }),
    };
    if (JSON.stringify(afterRuntime) !== JSON.stringify(beforeRuntime)) throw new Error('导入改变了玩家存档/非模板珠/档绑定日程');
    const install = {
      format: 'dhjq-story-install', schemaVersion: 1, storyId: manifest.storyId, storyVersion: manifest.storyVersion,
      gameId: manifest.gameId, contentHash: manifest.contentHash, installedAt: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(installManifestPath), { recursive: true });
    const temp = installManifestPath + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(install, null, 2), 'utf8');
    fs.renameSync(temp, installManifestPath);
    return { installed: true, manifest: install, counts: Object.fromEntries(manifest.files.map(f => [f.collection, f.count])) };
  } catch (error) {
    await restore(db, before);
    throw error;
  }
}
module.exports = { importStoryPack, assertManifest, compareVersions, readInstall };
