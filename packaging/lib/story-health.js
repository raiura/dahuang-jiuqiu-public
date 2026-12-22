/**
 * DATAHEALTH · 2026-12-21 · 故事包「引用体检」只读核心
 *
 * 定位：给 /api/book/story-health（以及未来前端「数据体检」面板）提供可重复的只读体检；
 * 不写库、不生成 ZIP、不改变导出器行为。
 *
 * 权威口径：必须复用导出器的同一份判定：
 *   - buildDistributionContext()（同一批模板 owner 上下文）
 *   - projectStoryDocument(..., { throwOnUnresolved:false })（同一个 checkRef）
 *   - 同样的 excludedTestDocs / excludedNonBookDocs 规则
 * 只把「原本在第一条 unresolved 就 throw」的行为在只读体检里改为聚合全量分组；
 * exportStoryDryRun / projectStoryDocument 默认行为仍 fail-closed（throwOnUnresolved 缺省 true）。
 */
'use strict';

const { collectionPlan, hasTestIdentity } = require('./story-pack');
const { buildDistributionContext, projectStoryDocument } = require('./story-distribution-fields');

const SAVE_ID = '__template__';
const MAX_SAMPLES = 3;

function clip(value, max = 160) {
  const s = value == null ? '' : String(value);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function sampleOf(projectedDoc, sourceDoc) {
  const d = projectedDoc || {};
  const s = sourceDoc || {};
  const text = d.summary || d.name || d.title || s.summary || s.name || s.title || '';
  return {
    id: String(d._id != null ? d._id : (s._id != null ? s._id : '')),
    entryId: String(d.entryId != null ? d.entryId : (s.entryId != null ? s.entryId : '')),
    ageTag: d.ageTag != null ? String(d.ageTag) : (s.ageTag != null ? String(s.ageTag) : ''),
    summary: clip(text, 160),
  };
}

function groupIdOf(item, ownerType) {
  return [String(item.collection || ''), String(item.field || ''), ownerType || '-', String(item.value || '')].join('|');
}

async function scanStoryReferenceHealth({ db, source, now = new Date() } = {}) {
  if (!db || typeof db.collection !== 'function') throw new Error('故事包引用体检需要 db');
  if (!source || !source.gameId) throw new Error('故事包引用体检需要 source.gameId');

  const plans = collectionPlan(source);
  // 与 exportStoryDryRun 的 isExcluded 同一口径：测试身份 / 非书字符 owner（仅 chronicle-v2）。
  const isExcluded = (name, doc) => {
    if (hasTestIdentity(doc)) return true;
    if (name === 'chronicle-v2' && doc.ownerType === 'character' && !String(doc.ownerId || '').startsWith('char_')) return true;
    return false;
  };
  const context = await buildDistributionContext({ db, source, isExcluded });

  let excludedTestDocs = 0;
  let excludedNonBookDocs = 0;
  let referenceChecked = 0;
  let referenceResolved = 0;
  let unresolvedDocs = 0;
  const counts = {};
  const groupsById = new Map();

  for (const plan of plans) {
    let included = 0;
    const cursor = db.collection(plan.name).find(plan.query).sort({ _id: 1 });
    for await (const doc of cursor) {
      // 与 exportStoryDryRun 逐条同序：先测试身份、再 non-book、再 validate/projection。
      if (hasTestIdentity(doc)) { excludedTestDocs += 1; continue; }
      if (plan.name === 'characterschedules' && !String(doc.characterId || '').startsWith('char_')) { excludedNonBookDocs += 1; continue; }
      if (plan.name === 'chronicle-v2' && doc.ownerType === 'character' && !String(doc.ownerId || '').startsWith('char_')) { excludedNonBookDocs += 1; continue; }

      const projected = projectStoryDocument(plan, doc, context, { throwOnUnresolved: false });
      const checks = projected.referenceChecks || { checked: 0, resolved: 0, unresolved: [] };
      referenceChecked += checks.checked;
      referenceResolved += checks.resolved;
      included += 1;

      if (!Array.isArray(checks.unresolved) || checks.unresolved.length === 0) continue;
      unresolvedDocs += 1;
      for (const item of checks.unresolved) {
        const value = item.value == null ? '' : String(item.value);
        const ownerType = (plan.name === 'chronicle-v2' && item.field === 'ownerId') ? (doc.ownerType || null) : null;
        const ownerId = (plan.name === 'chronicle-v2' && item.field === 'ownerId') ? value : null;
        const gid = groupIdOf(item, ownerType);
        let group = groupsById.get(gid);
        if (!group) {
          group = {
            id: gid,
            collection: item.collection || plan.name,
            field: item.field || '',
            value,
            ownerType,
            ownerId,
            count: 0,
            samples: [],
          };
          groupsById.set(gid, group);
        }
        group.count += 1;
        if (group.samples.length < MAX_SAMPLES) group.samples.push(sampleOf(projected.doc, doc));
      }
    }
    counts[plan.name] = included;
  }

  const groups = [...groupsById.values()].sort((a, b) => (b.count - a.count) || a.id.localeCompare(b.id));
  const unresolvedReferences = groups.reduce((sum, g) => sum + g.count, 0);

  return {
    format: 'dhjq-story-health',
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    scope: {
      gameId: source.gameId,
      saveId: SAVE_ID,
      storyId: source.storyId || null,
      storyVersion: source.storyVersion || null,
    },
    status: unresolvedReferences > 0 ? 'blocked' : 'ready',
    summary: {
      chronicleTemplate: counts['chronicle-v2'] || 0,
      referenceChecked,
      referenceResolved,
      unresolvedReferences,
      unresolvedDocs,
      unresolvedGroups: groups.length,
      excludedTestDocs,
      excludedNonBookDocs,
    },
    counts,
    groups,
  };
}

module.exports = { scanStoryReferenceHealth, SAVE_ID, MAX_SAMPLES };
