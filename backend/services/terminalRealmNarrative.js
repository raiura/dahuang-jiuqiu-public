'use strict';

const crypto = require('crypto');

const REALM_FLESH_MAX_PER_PARAGRAPH = 120;
const REALM_FLESH_BUDGET_TOTAL = 240;
const TECHNICAL_RE = /(?:localRealmId|parentSceneId|passageKey|blueprintId|activationId|designDigest|evidenceDigest|generationAttempt|realmBeadEntryId|metadata\.realm|^此境已到终态)/i;
const STRUCTURAL_SUMMARY_RE = /^(?:游境(?:封存|记录)?|首次生成并封存|realm(?:[:_-].+)?)$/i;

function clip(text, max) {
  return Array.from(String(text || '')).slice(0, max).join('');
}

function deriveRealmBeadEntryId(localRealmId) {
  const key = String(localRealmId || '').trim();
  if (!key) return '';
  return `realm_${crypto.createHash('sha256').update(`terminal-realm:${key}`, 'utf8').digest('hex').slice(0, 40)}`;
}

/** 只取叙事段；标题、metadata/ID/digest/技术行与超预算整段均不截半句塞入。 */
function firstRealmNarrativeParagraph(flesh, maxPerParagraph = REALM_FLESH_MAX_PER_PARAGRAPH) {
  const cap = Math.max(1, Number(maxPerParagraph) || REALM_FLESH_MAX_PER_PARAGRAPH);
  for (const raw of String(flesh || '').replace(/\r\n/g, '\n').split(/\n+/)) {
    const paragraph = raw.trim();
    if (!paragraph || /^【[^】]+】$/.test(paragraph) || TECHNICAL_RE.test(paragraph)) continue;
    if (Array.from(paragraph).length > cap) continue;
    return paragraph;
  }
  return '';
}

function isNarrativeRealmSummary(summary) {
  const text = String(summary || '').trim();
  if (!text || Array.from(text).length > 40 || STRUCTURAL_SUMMARY_RE.test(text)) return false;
  if (!/[\u4e00-\u9fff]/.test(text)) return false;
  if (/(?:local-realm|localRealmId|parentSceneId|blueprintId|activationId|designDigest|evidenceDigest|realmBeadEntryId)/i.test(text)) return false;
  return true;
}

function buildRealmSummary(realm) {
  const rawTitle = String(realm?.passage?.title || '').trim();
  const title = rawTitle && !/[a-z]{4,}/i.test(rawTitle) ? rawTitle : '旧境';
  const narrative = firstRealmNarrativeParagraph(realm?.sealedText, 80);
  const motifs = Array.isArray(realm?.motifs) ? realm.motifs.filter(Boolean).slice(0, 2) : [];
  const fallback = motifs.length
    ? `${motifs.join('、')}仍映着旧痕。`
    : '旧光仍在原处，等待来人回看。';
  const summary = `${title}，${narrative || fallback}`.replace(/\s+/g, ' ').trim();
  return clip(summary, 40);
}

/**
 * summary 永远保留作扫描点题；flesh 只对已选 realm 行补取，按段/总预算两层收口。
 * 显式非 realm 行是阴性对照：只补 summary-only 投影，不读取或拼接其 flesh。
 */
function projectRealmRecallRows(rows, fleshMap, options = {}) {
  const totalBudget = Math.max(0, Number(options.fleshBudget ?? REALM_FLESH_BUDGET_TOTAL) || 0);
  const maxPerParagraph = Math.max(1, Number(options.maxPerParagraph ?? REALM_FLESH_MAX_PER_PARAGRAPH) || REALM_FLESH_MAX_PER_PARAGRAPH);
  let remaining = totalBudget;
  return (Array.isArray(rows) ? rows : []).map(row => {
    const summary = String(row?.summary || '').trim();
    const explicitOther = (row?.beadType && row.beadType !== 'realm') || (row?.eventType && row.eventType !== 'realm');
    let fleshExcerpt = '';
    if (!explicitOther) {
      const id = String(row?.beadId || row?._id || '');
      const flesh = fleshMap && typeof fleshMap.get === 'function' ? fleshMap.get(id) : '';
      const candidate = firstRealmNarrativeParagraph(flesh, maxPerParagraph);
      if (candidate && Array.from(candidate).length <= remaining) {
        fleshExcerpt = candidate;
        remaining -= Array.from(candidate).length;
      }
    }
    return {
      ...row,
      summary,
      fleshExcerpt,
      recallMode: fleshExcerpt ? 'flesh' : 'summary',
      displayText: fleshExcerpt ? `${summary}\n${fleshExcerpt}` : summary
    };
  });
}

module.exports = {
  REALM_FLESH_MAX_PER_PARAGRAPH,
  REALM_FLESH_BUDGET_TOTAL,
  deriveRealmBeadEntryId,
  firstRealmNarrativeParagraph,
  isNarrativeRealmSummary,
  buildRealmSummary,
  projectRealmRecallRows
};
