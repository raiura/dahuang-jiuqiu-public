/**
 * relationshipPairViewService — 关系身份对**只读投影**（TD-20261124-RELIDPAIR-VIEW · 丙案）
 *
 * 权威不变：relationshipTags 是索引，ChronicleV2 是展开事实；本模块不写字段、不造新事实源。
 * 边界：
 *   - 只从 owner 的 outgoing 找 counterpart；incoming 仅取 counterpart 的回指边（reciprocal_only）。
 *   - 不扫描 incoming-only ⇒ 不按标签名猜秘密，不把反向视图当对方知情（C-4）。
 *   - 对象名/类别只走 entityRefResolver，owner 文档只走 ownerResolver。
 *   - 解珠限 gameId + saveId + entryId/materializedFrom，可跨 owner；当前档优先，模板兜底显式标记。
 *   - 不接 prompt、不接 recall、不迁移档内 UC；saveCopyLinkState 只诚实报告副本空链。
 */
'use strict';

const ownerResolver = require('./ownerResolver');
const entityRefResolver = require('./entityRefResolver');
const { toArray } = require('./playerRelationService');

const BEAD_SELECT = 'entryId materializedFrom saveId ownerType ownerId eventType layerType ageTag summary';

function text(value) {
  return String(value == null ? '' : value).trim();
}

function templateSaveId() {
  // 懒加载复用既有哨兵，避免本 Service 与召回链形成模块环。
  return require('./qianlongService').TEMPLATE_SAVE_ID || '__template__';
}

function normalizeTag(tag) {
  const targetCharId = text(tag && tag.targetCharId);
  if (!targetCharId) return null;
  return {
    tag: text(tag && tag.tag),
    targetCharId,
    detail: String((tag && tag.detail) || ''),
    yaobianBeadId: text(tag && tag.yaobianBeadId)
  };
}

function ownerRef(owner) {
  return {
    ownerType: owner.ownerType,
    ownerId: String(owner.ownerId),
    name: owner.name || ownerResolver.displayNameOf(owner.ownerType, owner.doc)
  };
}

/** ⑦只取 owner 自己 outgoing 标签的直接链接；manual 空链与 incoming-only 不入池。 */
function ownerLinkedBeadIds(owner) {
  return [...new Set(toArray(owner && owner.doc && owner.doc.relationshipTags)
    .map(normalizeTag)
    .filter(Boolean)
    .map(t => t.yaobianBeadId)
    .filter(Boolean))];
}

/** 按 entryId 去重并入召回候选；已有珠不被覆盖，返回真实新增数。 */
function mergeLinkedBeads(byEntry, beads) {
  let added = 0;
  for (const bead of (Array.isArray(beads) ? beads : [])) {
    const key = text(bead && bead.entryId);
    if (!key || byEntry.has(key)) continue;
    byEntry.set(key, bead);
    added++;
  }
  return added;
}

const RECALL_BEAD_SELECT = 'entryId materializedFrom saveId ownerType ownerId eventType layerType layer ageTag summary spacetime source createdAt flesh yaoAnchor yaoChange yaoProfile auraField';

/** ⑦当前档跨 owner 直链解珠：不查模板、不写库、不扫描 incoming-only。 */
async function loadOwnerLinkedBeads({ owner, gameId, saveId } = {}) {
  const ids = ownerLinkedBeadIds(owner);
  if (!ids.length) return [];
  const models = require('../models');
  return models.ChronicleV2.find({
    gameId,
    saveId,
    qianlong: true,
    $or: [{ entryId: { $in: ids } }, { materializedFrom: { $in: ids } }]
  }).select(RECALL_BEAD_SELECT).lean();
}

function buildBeadMap(beads) {
  const map = new Map();
  // 调用方保证当前档在前、模板在后；同源只留第一份，模板不得覆盖档内。
  for (const bead of (Array.isArray(beads) ? beads : [])) {
    const entryId = text(bead && bead.entryId);
    if (!entryId) continue;
    if (!map.has(entryId)) map.set(entryId, bead);
    const sourceId = text(bead && bead.materializedFrom);
    if (sourceId && !map.has(sourceId)) map.set(sourceId, bead);
  }
  return map;
}

function projectBead(bead, saveId) {
  if (!bead) return null;
  const entryId = text(bead.entryId);
  return {
    entryId,
    materializedFrom: text(bead.materializedFrom),
    saveId: text(bead.saveId),
    ownerType: text(bead.ownerType),
    ownerId: text(bead.ownerId),
    eventType: text(bead.eventType),
    layerType: text(bead.layerType),
    ageTag: text(bead.ageTag),
    summary: String(bead.summary || ''),
    resolution: text(bead.saveId) === text(saveId) ? 'save' : 'template_fallback'
  };
}

function saveCopyLinkState({ ownerType, direction, tag, saveCopyTags }) {
  if (ownerType !== ownerResolver.OWNER_TYPE_PLAYER_CHARACTER || direction !== 'outgoing') return 'not_applicable';
  if (!Array.isArray(saveCopyTags)) return 'no_save_copy';
  const matches = toArray(saveCopyTags)
    .map(normalizeTag)
    .filter(Boolean)
    .filter(t => t.tag === tag.tag && t.targetCharId === tag.targetCharId);
  if (!matches.length) return 'missing_copy_tag';
  if (matches.length > 1) return 'ambiguous';
  const copyBeadId = matches[0].yaobianBeadId;
  if (!copyBeadId) return 'empty_in_copy';
  return copyBeadId === tag.yaobianBeadId ? 'equal' : 'different';
}

function makeRelation({ direction, sourceOwner, targetOwner, tag, beadMap, saveId, saveCopyTags }) {
  const beadId = tag.yaobianBeadId;
  const bead = beadId ? beadMap.get(beadId) : null;
  return {
    direction,
    sourceOwnerType: sourceOwner.ownerType,
    sourceCharId: sourceOwner.ownerId,
    targetOwnerType: targetOwner.ownerType,
    targetCharId: targetOwner.ownerId,
    tag: tag.tag,
    detail: tag.detail,
    manual: !beadId,
    derived: !!beadId,
    yaobianBeadId: beadId,
    saveCopyLinkState: saveCopyLinkState({
      ownerType: sourceOwner.ownerType,
      direction,
      tag,
      saveCopyTags
    }),
    yaobianBead: projectBead(bead, saveId)
  };
}

/**
 * 纯构图函数（零 IO，供反事实锚直接攻击）。
 * counterpartOwners 只含 owner outgoing 指向的对象；本函数不会全局发现 incoming-only。
 */
function buildPairView({ owner, counterpartOwners = [], refs = new Map(), beads = [], saveId, saveCopyTags = null, allowedPlayerOwnerId = '', saveCopyOwnerId = null } = {}) {
  const self = ownerRef(owner);
  // 同一用户可有多个 UC：只有“当前档玩家就是本 owner”时，档内副本才可用来对照。
  const copyOwnerId = saveCopyOwnerId === null ? self.ownerId : text(saveCopyOwnerId);
  const effectiveSaveCopyTags = copyOwnerId && copyOwnerId !== self.ownerId ? null : saveCopyTags;
  const counterpartMap = new Map((counterpartOwners || []).map(item => [String(item.ownerId), item]));
  const beadMap = buildBeadMap(beads);
  const pairsByTarget = new Map();
  const selfTags = toArray(owner && owner.doc && owner.doc.relationshipTags).map(normalizeTag).filter(Boolean);

  const ensurePair = (targetId) => {
    const key = String(targetId);
    if (pairsByTarget.has(key)) return pairsByTarget.get(key);
    const ref = refs.get(key);
    const targetOwner = counterpartMap.get(key);
    if (!ref && !targetOwner) return null;
    const targetKind = (targetOwner && targetOwner.ownerType) || ref.kind;
    // 玩家角色只许指向本档当前玩家；无档可证时 fail-closed，不把他人 UC 拉进 join。
    if (targetKind === ownerResolver.OWNER_TYPE_PLAYER_CHARACTER && key !== text(allowedPlayerOwnerId)) return null;
    const pair = {
      targetCharId: key,
      targetOwnerType: targetKind,
      targetName: (targetOwner && targetOwner.name) || ref.name,
      relations: []
    };
    pairsByTarget.set(key, pair);
    return pair;
  };

  for (const tag of selfTags) {
    const pair = ensurePair(tag.targetCharId);
    if (!pair) continue; // 用名非 ID：对象解析不出就不呈现
    const targetOwner = counterpartMap.get(tag.targetCharId);
    const targetRef = targetOwner
      ? ownerRef(targetOwner)
      : { ownerType: pair.targetOwnerType, ownerId: pair.targetCharId, name: pair.targetName };
    pair.relations.push(makeRelation({
      direction: 'outgoing', sourceOwner: self, targetOwner: targetRef, tag,
      beadMap, saveId, saveCopyTags: effectiveSaveCopyTags
    }));

    // reciprocal_only：只取这个 counterpart 回指 owner 的边；不扫描任何 incoming-only。
    if (!targetOwner) continue;
    const reciprocalTags = toArray(targetOwner.doc && targetOwner.doc.relationshipTags)
      .map(normalizeTag)
      .filter(Boolean)
      .filter(t => t.targetCharId === self.ownerId);
    for (const incomingTag of reciprocalTags) {
      pair.relations.push(makeRelation({
        direction: 'incoming', sourceOwner: targetRef, targetOwner: self, tag: incomingTag,
        beadMap, saveId, saveCopyTags: null
      }));
    }
  }

  const relationshipPairs = [];
  let relationCount = 0;
  let outgoingCount = 0;
  let incomingCount = 0;
  let resolvedBeadCount = 0;
  let templateFallbackBeadCount = 0;
  let saveCopyEmptyLinkCount = 0;

  for (const pair of pairsByTarget.values()) {
    const seen = new Set();
    const relations = [];
    // 先统一 outgoing、再 incoming：即使一人多身份，镜像重复也只能保留 outgoing。
    const orderedRelations = [
      ...pair.relations.filter(r => r.direction === 'outgoing'),
      ...pair.relations.filter(r => r.direction === 'incoming')
    ];
    for (const relation of orderedRelations) {
      // JSON 元组编码，禁止用分隔符拼接造成 tag/detail 复合键碰撞。
      const key = JSON.stringify([relation.tag, relation.detail, relation.yaobianBeadId]);
      if (seen.has(key)) continue;
      seen.add(key);
      relations.push(relation);
      relationCount++;
      if (relation.direction === 'outgoing') outgoingCount++; else incomingCount++;
      if (relation.yaobianBead) {
        resolvedBeadCount++;
        if (relation.yaobianBead.resolution === 'template_fallback') templateFallbackBeadCount++;
      }
      if (relation.saveCopyLinkState === 'empty_in_copy') saveCopyEmptyLinkCount++;
    }
    if (!relations.length) continue;
    pair.relations = relations;
    relationshipPairs.push(pair);
  }

  return {
    relationshipPairs,
    relationshipPairMeta: {
      readOnly: true,
      incomingVisibility: 'reciprocal_only',
      promptInjection: false,
      pairCount: relationshipPairs.length,
      relationCount,
      outgoingCount,
      incomingCount,
      resolvedBeadCount,
      templateFallbackBeadCount,
      saveCopyEmptyLinkCount
    }
  };
}

/** DB 只读适配：只查本视图需要的 counterpart、珠与档内 UC 副本；不写任何集合。 */
async function loadPairView({ owner, saveId, gameId } = {}) {
  const models = require('../models');
  const templateId = templateSaveId();
  let saveCopyTags = null;
  let allowedPlayerOwnerId = '';
  if (text(saveId) !== text(templateId)) {
    const save = await models.UserSave.findById(saveId).select('data.userCharacter.characterId data.userCharacter.relationshipTags').lean();
    allowedPlayerOwnerId = text(save && save.data && save.data.userCharacter && save.data.userCharacter.characterId);
    if (owner.ownerType === ownerResolver.OWNER_TYPE_PLAYER_CHARACTER && save && save.data && save.data.userCharacter) {
      // UC 在但 relationshipTags 缺数组 = 空副本面（后续应报 missing_copy_tag），不是 no_save_copy。
      saveCopyTags = Array.isArray(save.data.userCharacter.relationshipTags)
        ? save.data.userCharacter.relationshipTags
        : [];
    }
  }

  const selfTags = toArray(owner && owner.doc && owner.doc.relationshipTags).map(normalizeTag).filter(Boolean);
  const targetIds = [...new Set(selfTags.map(t => t.targetCharId))];
  const refs = await entityRefResolver.resolveMany(targetIds);
  const counterpartOwners = [];
  for (const targetId of targetIds) {
    const ref = refs.get(targetId);
    if (!ref) continue;
    if (ref.kind === ownerResolver.OWNER_TYPE_PLAYER_CHARACTER && targetId !== allowedPlayerOwnerId) continue;
    const targetOwner = await ownerResolver.resolveOwner({ ownerType: ref.kind, ownerId: targetId, lean: true });
    if (targetOwner) counterpartOwners.push(targetOwner);
  }

  const selfId = String(owner.ownerId);
  const beadIds = new Set(selfTags.map(t => t.yaobianBeadId).filter(Boolean));
  for (const targetOwner of counterpartOwners) {
    for (const tag of toArray(targetOwner.doc && targetOwner.doc.relationshipTags).map(normalizeTag).filter(Boolean)) {
      if (tag.targetCharId === selfId && tag.yaobianBeadId) beadIds.add(tag.yaobianBeadId);
    }
  }

  const beads = [];
  const ids = [...beadIds];
  if (ids.length) {
    const idQuery = { $or: [{ entryId: { $in: ids } }, { materializedFrom: { $in: ids } }] };
    const current = await models.ChronicleV2.find({ gameId, saveId, ...idQuery }).select(BEAD_SELECT).lean();
    beads.push(...current);
    const foundTemplateIds = new Set();
    for (const bead of current) {
      foundTemplateIds.add(text(bead.entryId));
      if (text(bead.materializedFrom)) foundTemplateIds.add(text(bead.materializedFrom));
    }
    const missing = ids.filter(id => !foundTemplateIds.has(id));
    if (missing.length && text(saveId) !== text(templateId)) {
      const fallback = await models.ChronicleV2.find({
        gameId,
        saveId: templateId,
        $or: [{ entryId: { $in: missing } }, { materializedFrom: { $in: missing } }]
      }).select(BEAD_SELECT).lean();
      beads.push(...fallback);
    }
  }

  return buildPairView({ owner, counterpartOwners, refs, beads, saveId, saveCopyTags, allowedPlayerOwnerId, saveCopyOwnerId: allowedPlayerOwnerId });
}

module.exports = { buildPairView, loadPairView, ownerLinkedBeadIds, mergeLinkedBeads, loadOwnerLinkedBeads };
