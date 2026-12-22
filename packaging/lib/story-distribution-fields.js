/**
 * DIST-1 · 故事分发出厂投影：includeInitial / excludeRuntime / rebuildDerived / preserveOnUpgrade。
 */
const TimeEngine = require('../../backend/services/timeEngine');

const INCLUDE = {
  games: ['_id','title','subtitle','slug','cover','background','description','worldSetting','genre','tags','status','visibility','creatorName','config'],
  characters: ['_id','name','characterId','gameId','gender','factionId','factionRole','factionTitle','visual','core','activation','examples','lorebook','injection','congenital','observationProtocol','initialState','relationshipTags','cultivation','schedule','behaviorTree','mingPan','meta','prompt'],
  scenes: ['_id','gameId','sceneId','sceneName','description','parentRef','adjacentScenes','x','y','editorAspect','worldAnchor','accessMode','sceneTags','defaultCharacters','interactableObjects','backgroundCG','hexagram','sixViews','bearing','isCutoff','isStartScene','birthTime','historicalAura','hourlyAtmosphere','openHours','iconId','customIconUrl','iconScale','freeMovement','sixViewPrompt','parentRegion','parentSettlement','metadata','season','specialEvents','characterIds','connections','isHidden','isHub','lighting','npcProbability','objectIds','type','tags'],
  worldbookentries: ['_id','entryType','name','keys','content','enabled','priority','matchType','caseSensitive','insertPosition','depth','group','comment','gameId'],
  calendarconfigs: ['_id','calendarName','description','timeUnits','anchorTime','startTime','timeMode','rangeStart','gameId'],
  characterschedules: ['_id','gameId','characterId','characterName','saveId','baseSchedule','creatorLocks','specialSchedules','relationshipModifiers'],
  'gallery-v2': ['_id','gameId','name','url','thumbnail','type','triggerSystem','display','constraints','metadata'],
  objects: ['_id','objectId','gameId','name','congenital','birthTime','defaultSceneId','defaultLocation','initialOwnerId','initialOwnerType','kind','bearerHistory','isVisible','fameScope','mingPan','celestial'],
  factions: ['_id','gameId','name','desc','headquarters','factionType','color','territory','memberRoles','foundingTime','isRogueCollective','relationalFlags','leaderId','memberIds','hexagram','meta'],
  'chronicle-v2': ['_id','entryId','gameId','saveId','layer','layerType','spacetime','sceneId','ownerType','ownerId','narrativeDensity','summary','flesh','aura','eventType','beadType','condensedFrom','condensed','hooks','relationshipDelta','qianlong','ageTag','targetCharIds','materializedFrom','locations','experienceMeta','coreMomentPreserved','source','authorLocked','schemaVersion','observationField','characterAnchor','participants','vrc','objectAnchor','sceneAnchor','factionAnchor','reflection','linkedExperienceId','beadManifest','subjective','objective','celestial','coldStorage','objectCondensed','isStaticInterval','yaoProfile','npcMovementMeta','movementMeta','auraField','relationLabel','relationMeta','renown','eventActorIds','metadata','yaoAnchor','yaoChange'],
};
const DROP = {
  characters: ['runtimeState','acquired','relationship','favor','trust','mood','color','image','enabled','keys','priority','_legacy','createdAt','updatedAt','__v','behaviorTree.variables','behaviorTree.lastUpdated','schedule.lastUpdated','meta.createdAt','meta.updatedAt'],
  scenes: ['factionOwnershipCache','parentPath','depth','weather','timeOfDay','status','createdAt','updatedAt','__v','historicalAura.lastUpdated'],
  worldbookentries: ['usageCount','lastTriggered','createdAt','updatedAt','__v'],
  calendarconfigs: ['createdAt','updatedAt','__v','startTime.display'],
  characterschedules: ['hexagramHistory','currentHexagram','createdAt','updatedAt','__v'],
  'gallery-v2': ['metadata.usageCount','metadata.updatedAt','createdAt','updatedAt','__v'],
  objects: ['sixStates','currentSceneId','currentLocation','createdAt','updatedAt','__v'],
  factions: ['dynamics','createdAt','updatedAt','__v'],
  games: ['stats','creator','parentGame','chatUIConfig','version','worldVersion','createdAt','updatedAt','__v'],
  'chronicle-v2': ['accessStats','versionHistory','userId','clientRequestId','metadata.collapsedAt','metadata.collapsedAtGameDays','provenance.digest','provenance.at','createdAt','updatedAt','__v'],
};
const PRESERVE_ON_UPGRADE = {
  games: ['stats','creator','parentGame','chatUIConfig','runtimeUi'],
  characters: ['runtimeState','acquired','relationship','playerEvolution'],
  scenes: ['factionOwnershipCache','localOverrides'],
  factions: ['dynamics','saveSpecificMembers'],
  objects: ['UserSave.objectInstances'],
  characterschedules: ['saveId!=null','currentHexagram','hexagramHistory'],
  'gallery-v2': ['metadata.usageCount','localAssetChanges'],
  calendarconfigs: ['saveGameTime'],
  worldbookentries: ['usageCount','lastTriggered'],
  'chronicle-v2': ['accessStats','collapsedAt','versionHistory','runtimeMetadata'],
};
function isPlainObject(v) { return v && typeof v === 'object' && !Array.isArray(v) && !v._bsontype && !(v instanceof Date) && !Buffer.isBuffer(v); }
function deletePath(doc, path) {
  const parts = path.split('.');
  let cur = doc;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!isPlainObject(cur) && !Array.isArray(cur)) return;
    cur = cur[parts[i]];
  }
  if (cur && typeof cur === 'object') delete cur[parts.at(-1)];
}
function pickTop(doc, includes) {
  const out = {};
  for (const key of includes) if (Object.prototype.hasOwnProperty.call(doc, key)) out[key] = doc[key];
  return out;
}
function idOf(v) { return v == null ? '' : String(v); }
function checkRef(out, collection, field, value, map, kind = 'id') {
  if (value == null || value === '') return;
  const id = idOf(value);
  const resolved = kind === 'world' ? true : Boolean(map && map.has(id));
  out.referenceChecks.checked += 1;
  if (resolved) out.referenceChecks.resolved += 1;
  else out.referenceChecks.unresolved.push({ collection, field, value: id });
}
function parentChain(scene, scenesById) {
  const chain = [];
  const seen = new Set();
  let cur = scene;
  while (cur) {
    const id = idOf(cur.sceneId);
    if (!id || seen.has(id) || chain.length > 64) throw new Error(`scene父链环/超限: ${id}`);
    seen.add(id);
    chain.push(id);
    const parent = idOf(cur.parentRef);
    if (!parent) break;
    const next = scenesById.get(parent);
    if (!next) throw new Error(`scene parentRef无法解析: ${parent}`);
    cur = next;
  }
  return chain.reverse();
}
function buildDerivedContext(docs) {
  const by = (name) => new Map((docs[name] || []).map(d => [idOf(d._id || d[`${name.slice(0, -1)}Id`] || d.sceneId || d.characterId || d.objectId), d]));
  const scenesById = new Map((docs.scenes || []).map(d => [idOf(d.sceneId), d]));
  const charactersById = new Map((docs.characters || []).map(d => [idOf(d._id), d]));
  const factionsById = new Map((docs.factions || []).map(d => [idOf(d._id), d]));
  const objectsById = new Map((docs.objects || []).map(d => [idOf(d.objectId || d._id), d]));
  const territory = new Map();
  for (const faction of docs.factions || []) {
    for (const node of faction.territory?.nodes || []) {
      if (node.sceneId) territory.set(idOf(node.sceneId), { factionId: faction._id, factionName: faction.name, factionColor: faction.color || '' });
    }
  }
  return { scenesById, charactersById, factionsById, objectsById, territory, calendars: docs.calendarconfigs || [] };
}
function projectStoryDocument(plan, sourceDoc, context, options = {}) {
  // ★2026-12-21 DATAHEALTH：默认 throwOnUnresolved=true 保持导出 fail-closed 原行为；
  // 只读体检传 false 才能在同一个 checkRef 口径下聚合全部 unresolved（绝不用于导出跳过）。
  const throwOnUnresolved = options.throwOnUnresolved !== false;
  const name = plan.name;
  const out = { droppedFields: [], unmappedFields: [], rebuiltFields: [], referenceChecks: { checked: 0, resolved: 0, unresolved: [], dropped: [] } };
  let doc;
  if (name === 'chronicle-v2') {
    doc = pickTop(sourceDoc, INCLUDE[name] || []);
    for (const key of Object.keys(sourceDoc)) if (!(INCLUDE[name] || []).includes(key)) out.unmappedFields.push(key);
  } else {
    doc = pickTop(sourceDoc, INCLUDE[name] || []);
    for (const key of Object.keys(sourceDoc)) if (!(INCLUDE[name] || []).includes(key)) out.unmappedFields.push(key);
  }
  for (const path of DROP[name] || []) { deletePath(doc, path); out.droppedFields.push(path); }
  if (name === 'factions') {
    checkRef(out, name, 'headquarters', doc.headquarters, context.scenesById);
    for (const node of doc.territory?.nodes || []) checkRef(out, name, 'territory.nodes[].sceneId', node.sceneId, context.scenesById);
    if (Array.isArray(doc.relationalFlags)) {
      doc.relationalFlags = doc.relationalFlags.filter(flag => flag.origin === 'manual');
    }
    const leader = context.charactersById.get(idOf(doc.leaderId));
    if (leader?.congenital?.hexagram?.name) {
      doc.hexagram = leader.congenital.hexagram.name;
      out.rebuiltFields.push('hexagram<-leader.congenital.hexagram.name');
    }
    checkRef(out, name, 'leaderId', doc.leaderId, context.charactersById);
    for (const id of doc.memberIds || []) checkRef(out, name, 'memberIds[]', id, context.charactersById);
    for (const flag of doc.relationalFlags || []) checkRef(out, name, 'relationalFlags[].targetFactionId', flag.targetFactionId, context.factionsById);
  }
  if (name === 'scenes') {
    const chain = parentChain(doc, context.scenesById);
    doc.parentPath = chain.slice(0, -1).join('/');
    doc.depth = chain.length;
    out.rebuiltFields.push('parentPath<-parentRef', 'depth<-parentRef');
    for (const adjacent of doc.adjacentScenes || []) checkRef(out, name, 'adjacentScenes[]', adjacent?.sceneId || adjacent, context.scenesById);
    const territory = context.territory.get(idOf(doc.sceneId));
    if (territory) {
      doc.factionOwnershipCache = { ...territory, syncedAt: null };
      out.rebuiltFields.push('factionOwnershipCache<-Faction.territory');
    }
    checkRef(out, name, 'parentRef', doc.parentRef, context.scenesById);
    for (const id of doc.defaultCharacters || []) checkRef(out, name, 'defaultCharacters[]', id, context.charactersById);
    for (const id of doc.interactableObjects || []) checkRef(out, name, 'interactableObjects[]', id, context.objectsById);
  }
  if (name === 'characters') {
    checkRef(out, name, 'factionId', doc.factionId, context.factionsById);
    for (const tag of doc.relationshipTags || []) {
      const beadId = tag.yaobianBeadId;
      if (beadId && !context.chronicleByEntryId.has(idOf(beadId))) {
        delete tag.yaobianBeadId;
        out.droppedFields.push('relationshipTags[].yaobianBeadId(unresolved)');
        out.referenceChecks.dropped.push({ field: 'relationshipTags[].yaobianBeadId', value: idOf(beadId) });
      } else if (beadId) {
        out.referenceChecks.checked += 1;
        out.referenceChecks.resolved += 1;
      }
    }
  }
  if (name === 'objects') {
    checkRef(out, name, 'defaultSceneId', doc.defaultSceneId, context.scenesById);
  }
  if (name === 'characterschedules') {
    if (Array.isArray(doc.specialSchedules)) {
      for (const entry of doc.specialSchedules) {
        delete entry.originYaoChange;
        delete entry.revokedAtChen;
        delete entry.revokedByBeadId;
        out.droppedFields.push('specialSchedules[].originYaoChange', 'specialSchedules[].revokedAtChen', 'specialSchedules[].revokedByBeadId');
      }
    }
    checkRef(out, name, 'characterId', doc.characterId, context.charactersById);
  }
  if (name === 'gallery-v2') {
    const sourceSceneId = doc.metadata?.sourceSceneId;
    if (sourceSceneId && !context.scenesById.has(idOf(sourceSceneId))) {
      delete doc.metadata.sourceSceneId;
      out.droppedFields.push('metadata.sourceSceneId(unresolved-derived)');
      out.referenceChecks.dropped.push({ field: 'metadata.sourceSceneId', value: idOf(sourceSceneId) });
    } else {
      checkRef(out, name, 'metadata.sourceSceneId', sourceSceneId, context.scenesById);
    }
  }
  if (name === 'calendarconfigs') {
    const calendar = context.calendars.find(c => c.calendarName === doc.calendarName) || (context.calendars.length === 1 ? context.calendars[0] : null);
    if (!calendar) throw new Error(`calendarconfigs: 找不到与 ${doc.calendarName || '(未命名)'} 对应的历法配置`);
    if (doc.startTime) {
      doc.startTime.display = TimeEngine.formatGameTime(doc.startTime, calendar);
      out.rebuiltFields.push('startTime.display<-TimeEngine.formatGameTime');
    }
  }
  if (name === 'chronicle-v2') {
    if (doc.materializedFrom && /^mem_/i.test(String(doc.materializedFrom))) {
      out.droppedFields.push('materializedFrom(non-template-provenance)');
      out.referenceChecks.dropped.push({ field: 'materializedFrom', value: String(doc.materializedFrom) });
      delete doc.materializedFrom;
    }
    const ownerMap = { character: context.charactersById, faction: context.factionsById, scene: context.scenesById, object: context.objectsById }[doc.ownerType];
    if (ownerMap) checkRef(out, name, 'ownerId', doc.ownerId, ownerMap);
  }
  if (out.referenceChecks.unresolved.length && throwOnUnresolved) {
    const err = new Error(`${name}: 跨集合引用无法解析 ${out.referenceChecks.unresolved.slice(0, 5).map(x => `${x.field}=${x.value}`).join(', ')}`);
    err.code = 'STORY_REFERENCE';
    err.details = out.referenceChecks.unresolved;
    throw err;
  }
  return { doc, ...out };
}
async function collectDocs(db, name, query) {
  const docs = [];
  for await (const doc of db.collection(name).find(query).sort({ _id: 1 })) docs.push(doc);
  return docs;
}
async function buildDistributionContext({ db, source, isExcluded = () => false }) {
  const docs = {};
  for (const name of ['characters','scenes','factions','objects','calendarconfigs']) {
    docs[name] = (await collectDocs(db, name, { gameId: source.gameId })).filter(doc => !isExcluded(name, doc));
  }
  const narrativeIds = [];
  for await (const doc of db.collection('chronicle-v2').find({ gameId: source.gameId, saveId: '__template__' }).project({ entryId: 1, ownerType: 1, ownerId: 1 }).sort({ _id: 1 })) {
    if (!isExcluded('chronicle-v2', doc)) narrativeIds.push(idOf(doc.entryId));
  }
  return { ...buildDerivedContext(docs), chronicleByEntryId: new Map(narrativeIds.map(id => [id, true])) };
}
module.exports = { INCLUDE, DROP, PRESERVE_ON_UPGRADE, projectStoryDocument, buildDistributionContext, parentChain };
