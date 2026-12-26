'use strict';

const axios = require('axios');
const { assertExternalAIAllowed } = require('../utils/testExternalAiGuard');

const DIMENSIONS = ['地底', '地表', '人境', '天际', '灵脉', '虚空'];
const TITLE_SUFFIXES = ['回音', '旧痕', '余光', '沉响'];
const ATMOSPHERES = ['寒', '幽', '静', '明', '空'];
const DISCOVERY_MODES = ['open', 'observe', 'explore'];
const REQUIRED_KEYS = [
  'passageKey', 'theme', 'titleSuffix', 'parentSceneId', 'dimension',
  'scope', 'terminal', 'evidenceRefs', 'motifs', 'atmosphere'
];
const OPTIONAL_KEYS = ['displayName', 'entryPrompt', 'clues', 'discoveryMode'];
const AUTHOR_KEYS = [...REQUIRED_KEYS, ...OPTIONAL_KEYS];
const RESERVED_PASSAGE_KEYS = new Set(['sword-rift']);
const ENTITY_SUFFIXES = [
  '守剑人', '掌门人', '宗主', '长老', '真人', '道人', '剑仙', '仙人', '师尊', '师父',
  '修士', '剑客', '弟子', '老人', '老者', '少女', '少年', '男子', '女子', '妇人', '孩童',
  '剑宗', '剑派', '宗', '派', '村', '镇', '城', '庐', '阁', '楼', '宫', '殿', '寺', '庙',
  '宅', '院', '铺', '坊', '舍', '居', '斋', '苑', '祠', '堡', '寨', '府', '塔', '亭',
  '池', '潭', '谷', '山', '河', '江', '湖', '海', '崖', '桥', '洞', '窟', '穴', '原', '林', '岛', '泉', '涧', '泽'
];
const GENERIC_REALM_TERMS = [
  '秘密洞穴', '秘密洞窟', '隐秘洞穴', '隐秘洞窟', '洞穴', '洞窟', '石窟', '密室',
  '暗道', '裂隙', '深处', '空间', '秘境', '游境', '回音', '旧痕', '余光', '沉响'
];
const GENERIC_ENTITY_WORDS = new Set([
  '真人', '道人', '仙人', '老人', '老者', '少女', '少年', '男子', '女子', '妇人', '孩童',
  '宗', '派', '村', '镇', '城', '庐', '阁', '楼', '宫', '殿', '寺', '庙', '宅', '院', '铺', '坊',
  '舍', '居', '斋', '苑', '祠', '堡', '寨', '府', '塔', '亭'
]);
const HUMAN_ACTION_PATTERN = /([\u3400-\u9fff]{2,12}?)(?:仍在|正在|在|忽然|突然|便|又|再|仍|正)?(?:说|道|问|答|笑|点头|摇头|伸手|走来|站着|坐着|守着|等待|拭剑|抚剑|拔剑|收剑|挥剑|吟唱|低语|呼喊|招手|转身|凝视|沉思|行礼|跪拜)/g;
const MEETING_PATTERN = /(?:遇见|见到|看到|看见|听到|听见|拜见|拜访|寻找|找寻|呼唤|叫来|请来|询问)([\u3400-\u9fff]{2,6})/g;
const COMPANION_PATTERN = /(?:与|和|跟|同)([\u3400-\u9fff]{2,6}?)(?=同行|同往|一起)/g;
const COMPOUND_PLACE_PATTERN = /([\u3400-\u9fff]{0,8}(?:潭底|池底|湖底|河底|海底))/g;
const COMPOUND_PLACE_WORDS = new Set(['潭底', '池底', '湖底', '河底', '海底']);
const ENTITY_PREFIXES = [
  '循着', '沿着', '顺着', '寻找', '寻到', '发现', '走进', '走入', '前往', '穿过', '来到',
  '此处', '似有', '似乎', '隐约', '可见', '藏着', '循', '沿', '顺', '找', '寻', '看', '见',
  '闻', '听', '探', '入', '到', '去', '来', '在', '于', '向', '的', '了', '着', '与', '和',
  '或', '并', '且', '是', '有', '上', '下', '中', '前', '后', '左', '右', '内', '外'
];
const ENTITY_BOUNDARIES = [...new Set([
  ...ENTITY_PREFIXES, '自', '从', '以', '指向', '同行', '同往', '一起', '说', '道', '问', '答',
  '旁', '旁侧', '旁边', '附近', '之中', '中的', '里', '底'
])].sort((a, b) => b.length - a.length);

class TerminalRealmAuthorAssistError extends Error {
  constructor(message, code, status = 400, details = {}) {
    super(message);
    this.name = 'TerminalRealmAuthorAssistError';
    this.code = code;
    this.status = status;
    Object.assign(this, details);
  }
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function fail(message, code, status = 400, details = {}) {
  throw new TerminalRealmAuthorAssistError(message, code, status, details);
}

function textForEvidenceRef(evidence, ref) {
  if (ref === 'description') return typeof evidence?.description === 'string' ? evidence.description : '';
  if (ref === 'historicalAura.description') return typeof evidence?.history === 'string' ? evidence.history : '';
  if (ref === 'children') {
    return (Array.isArray(evidence?.children) ? evidence.children : [])
      .map(child => `${child?.sceneName || ''} ${child?.sceneId || ''}`).join('\n');
  }
  if (typeof ref === 'string' && ref.startsWith('sixViews.')) {
    const dimension = ref.slice('sixViews.'.length);
    const view = (Array.isArray(evidence?.sixViews) ? evidence.sixViews : [])
      .find(item => item?.dimension === dimension);
    return typeof view?.description === 'string' ? view.description : '';
  }
  return '';
}

function availableEvidenceRefs(evidence) {
  const refs = [];
  if (typeof evidence?.description === 'string' && evidence.description.trim()) refs.push('description');
  for (const view of Array.isArray(evidence?.sixViews) ? evidence.sixViews : []) {
    if (DIMENSIONS.includes(view?.dimension) && typeof view?.description === 'string' && view.description.trim()) {
      refs.push(`sixViews.${view.dimension}`);
    }
  }
  if (typeof evidence?.history === 'string' && evidence.history.trim()) refs.push('historicalAura.description');
  if (Array.isArray(evidence?.children) && evidence.children.length) refs.push('children');
  return refs;
}

function buildAuthorDraftPolicy(context, evidence, targetPassageKey = null) {
  if (targetPassageKey !== null && (typeof targetPassageKey !== 'string' || !targetPassageKey.trim())) {
    fail('作者草稿目标标识无效。', 'AUTHOR_TARGET_INVALID');
  }
  const key = targetPassageKey === null ? null : targetPassageKey.trim();
  const selected = key
    ? (context?.design?.authorBlueprints || []).find(item => item?.passageKey === key)
    : null;
  if (key && !selected) fail('当前卡片已不存在，请重新选择后再生成作者草稿。', 'AUTHOR_TARGET_NOT_FOUND', 409);
  const allowedDimensions = selected
    ? [selected.dimension]
    : (Array.isArray(evidence?.sixViews) ? evidence.sixViews : [])
      .filter(view => DIMENSIONS.includes(view?.dimension) && typeof view?.description === 'string' && view.description.trim())
      .map(view => view.dimension);
  if (!allowedDimensions.length || allowedDimensions.some(dimension => !DIMENSIONS.includes(dimension))) {
    fail(selected
      ? '当前卡片的六观无效，请先在卡片中修正。'
      : '没有带公开内容的六观可选；请先补齐六观，或新建并选中一张作者卡片。',
    'AUTHOR_DIMENSION_UNAVAILABLE', 409);
  }
  if (!availableEvidenceRefs(evidence).length) {
    fail('当前 Scene 没有可用于作者草稿的真实证据；请先补齐场景描述或六观。',
      'AUTHOR_EVIDENCE_REQUIRED', 409);
  }
  return {
    parentSceneId: context?.parentSceneId,
    selectedPassageKey: selected?.passageKey || null,
    allowedDimensions,
    scope: 'save',
    terminal: true,
    requireThemeEvidence: true
  };
}

async function projectAuthorEvidence(models, scene) {
  const children = await models.Scene.find({
    gameId: scene.gameId,
    parentRef: scene.sceneId,
    deprecated: { $ne: true }
  }).select('sceneId sceneName -_id').sort({ sceneId: 1 }).lean();
  return {
    gameId: scene.gameId,
    description: typeof scene.description === 'string' ? scene.description : '',
    sixViews: (Array.isArray(scene.sixViews) ? scene.sixViews : []).map(view => ({
      dimension: typeof view?.dimension === 'string' ? view.dimension : '',
      description: typeof view?.description === 'string' ? view.description : ''
    })),
    history: typeof scene.historicalAura?.description === 'string' ? scene.historicalAura.description : '',
    children: children.map(child => ({ sceneId: child.sceneId || '', sceneName: child.sceneName || '' })),
    unknowns: [],
    sourceRefs: ['description', 'sixViews', 'historicalAura.description', 'children']
  };
}

function excerpt(text, needle) {
  const source = String(text || '');
  const index = source.indexOf(needle);
  if (index < 0) return '';
  const start = Math.max(0, index - 28);
  const end = Math.min(source.length, index + needle.length + 36);
  return `${start > 0 ? '…' : ''}${source.slice(start, end).trim()}${end < source.length ? '…' : ''}`;
}

function evidenceForValue(value, refs, evidence) {
  const sources = [];
  if (typeof value !== 'string' || !value.trim()) return sources;
  for (const ref of refs) {
    const text = textForEvidenceRef(evidence, ref);
    if (text.includes(value)) sources.push({ ref, excerpt: excerpt(text, value) });
  }
  return sources;
}

const THEME_COMPOUND_WORDS = new Set([
  '断剑', '残刃', '石床', '旧灯', '剑气', '薄冰', '寒潭', '人影', '石阶', '浅痕', '旧锋',
  '旧痕', '潭底', '沉响', '回音', '余光', '洗剑池', '青碧石床', '水下旧锋'
]);
const THEME_STOP_WORDS = new Set([
  '此地', '这里', '场景', '描述', '似乎', '仿佛', '一个', '一处', '可以', '已经', '没有',
  '穿过', '照着', '往来', '寻找', '循着', '沿着', '下行', '位于', '弥漫', '闪烁', '倒映',
  '延伸', '回荡', '覆盖', '露出', '留下', '形成', '以及', '因为', '所以', '但是', '只是',
  '仍然', '缓缓', '静静', '悄悄', '沉着', '偶有'
]);

function evidenceTermsForTheme(refs, evidence, motifEvidence, clueEvidence) {
  const terms = new Set();
  for (const item of [...motifEvidence, ...clueEvidence]) {
    const length = Array.from(item.value || '').length;
    if (item.sources.length && length >= 2 && length <= 12) terms.add(item.value);
  }
  for (const ref of refs) {
    const text = textForEvidenceRef(evidence, ref);
    if (!text) continue;
    for (const word of THEME_COMPOUND_WORDS) if (text.includes(word)) terms.add(word);
    try {
      const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
      for (const part of segmenter.segment(text)) {
        if (!part.isWordLike) continue;
        const word = part.segment;
        const length = Array.from(word).length;
        if (length >= 2 && length <= 12 && !THEME_STOP_WORDS.has(word)) terms.add(word);
      }
    } catch (_) { /* 候选 motifs/clues 与受控完整词仍可组成主题。 */ }
  }
  return [...terms].sort((a, b) => Array.from(b).length - Array.from(a).length);
}

function completelyCoveredByEvidenceTerms(theme, terms) {
  const chars = Array.from(theme);
  const reachable = Array(chars.length + 1).fill(false);
  reachable[0] = true;
  for (let index = 0; index < chars.length; index += 1) {
    if (!reachable[index]) continue;
    for (const term of terms) {
      const part = Array.from(term);
      if (!part.length || index + part.length > chars.length) continue;
      if (chars.slice(index, index + part.length).join('') === term) reachable[index + part.length] = true;
    }
  }
  return reachable[chars.length];
}

function themeHasEvidence(theme, refs, evidence, motifEvidence, clueEvidence) {
  const citedText = refs.map(ref => textForEvidenceRef(evidence, ref)).join('\n');
  if (citedText.includes(theme)) return true;
  return completelyCoveredByEvidenceTerms(theme, evidenceTermsForTheme(refs, evidence, motifEvidence, clueEvidence));
}

function trimEntityPrefix(value) {
  let result = value;
  let changed = true;
  while (changed) {
    changed = false;
    for (const prefix of ENTITY_PREFIXES) {
      if (result.startsWith(prefix) && result.length > prefix.length) {
        result = result.slice(prefix.length);
        changed = true;
      }
    }
  }
  return result;
}

function longestReasonableEntity(value, maxLength = 12) {
  let result = String(value || '').replace(/^[\s，。；！？、：,.!?;:]+|[\s，。；！？、：,.!?;:]+$/g, '');
  if (COMPOUND_PLACE_WORDS.has(result)) return result;
  for (const boundary of ENTITY_BOUNDARIES) {
    const index = result.lastIndexOf(boundary);
    if (index < 0) continue;
    const next = result.slice(index + boundary.length).replace(/^[\s，。；！？、：,.!?;:]+/, '');
    if (next) result = next;
    if (COMPOUND_PLACE_WORDS.has(result)) return result;
  }
  result = trimEntityPrefix(result).replace(/[的了与和及或而在有是，。；！？、：,.!?;:\s]+$/g, '');
  const length = Array.from(result).length;
  if (length < 2 || length > maxLength || GENERIC_ENTITY_WORDS.has(result)) return '';
  return result;
}

function entryPromptEntities(entryPrompt) {
  let source = String(entryPrompt || '');
  for (const term of GENERIC_REALM_TERMS) source = source.split(term).join('　');
  const entities = new Set();
  const clauses = source.split(/[，。；！？、：,.!?;:\n]+/).map(item => item.trim()).filter(Boolean);
  for (const clause of clauses) {
    for (const match of clause.matchAll(COMPOUND_PLACE_PATTERN)) {
      const candidate = longestReasonableEntity(match[1]);
      if (candidate) entities.add(candidate);
    }
    for (const suffix of ENTITY_SUFFIXES) {
      let from = 0;
      while (from < clause.length) {
        const found = clause.indexOf(suffix, from);
        if (found < 0) break;
        const begin = Math.max(0, found - 8);
        const prefix = clause.slice(begin, found);
        let specific = '';
        for (let size = Math.min(8, prefix.length); size >= 0 && !specific; size -= 1) {
          const candidate = longestReasonableEntity(`${prefix.slice(prefix.length - size)}${suffix}`);
          if (candidate) specific = candidate;
        }
        if (specific) entities.add(specific);
        from = found + suffix.length;
      }
    }
    for (const match of clause.matchAll(HUMAN_ACTION_PATTERN)) {
      const candidate = longestReasonableEntity(match[1], 6);
      if (candidate) entities.add(candidate);
    }
    for (const match of clause.matchAll(MEETING_PATTERN)) {
      const candidate = longestReasonableEntity(match[1], 6);
      if (candidate) entities.add(candidate);
    }
    for (const match of clause.matchAll(COMPANION_PATTERN)) {
      const candidate = longestReasonableEntity(match[1], 6);
      if (candidate) entities.add(candidate);
    }
  }
  return [...entities];
}

function validateShape(candidate, policy) {
  if (!isPlainObject(candidate)) fail('AI 草稿必须是 JSON 对象。', 'INVALID_AUTHOR_DRAFT_SHAPE');
  const keys = Object.keys(candidate);
  const missing = REQUIRED_KEYS.filter(key => !keys.includes(key));
  const unknown = keys.filter(key => !AUTHOR_KEYS.includes(key));
  if (missing.length || unknown.length) {
    fail(`AI 草稿字段不符：缺少 ${missing.join('、') || '无'}；多出 ${unknown.join('、') || '无'}。`,
      'INVALID_AUTHOR_DRAFT_SHAPE', 400, { missing, unknown });
  }
  if (!/^[a-z][a-z0-9-]{1,47}$/.test(candidate.passageKey)) {
    fail('草稿标识格式不正确；采用时会改用当前卡片的稳定标识。', 'INVALID_PASSAGE_KEY');
  }
  if (RESERVED_PASSAGE_KEYS.has(candidate.passageKey)) {
    fail('该草稿标识属于既有固定入口，不能覆盖。', 'RESERVED_PASSAGE_KEY', 409);
  }
  if (typeof candidate.parentSceneId !== 'string' || candidate.parentSceneId !== policy.parentSceneId
      || candidate.parentSceneId.startsWith('local-realm-')) {
    fail('草稿父场景未获当前作者图纸授权。', 'PARENT_SCENE_NOT_AUTHORIZED', 403);
  }
  if (!DIMENSIONS.includes(candidate.dimension) || !policy.allowedDimensions.includes(candidate.dimension)) {
    fail(`六观「${candidate.dimension}」不在本次允许生成的范围内。`, 'DIMENSION_NOT_ALLOWED', 403);
  }
  if (typeof candidate.theme !== 'string' || !candidate.theme.trim() || candidate.theme.length > 40) {
    fail('草稿主题须为 1–40 字的字符串。', 'INVALID_THEME');
  }
  if (!TITLE_SUFFIXES.includes(candidate.titleSuffix)) fail('题名尾缀不在受控词表中。', 'INVALID_TITLE_SUFFIX');
  if (candidate.scope !== 'save' || policy.scope !== 'save') fail('草稿 scope 只能为 save。', 'INVALID_SCOPE');
  if (candidate.terminal !== true || policy.terminal !== true) fail('草稿 terminal 只能为 true。', 'INVALID_TERMINAL');
  if (!Array.isArray(candidate.evidenceRefs) || candidate.evidenceRefs.length < 1
      || candidate.evidenceRefs.length > 8 || candidate.evidenceRefs.some(ref => typeof ref !== 'string' || !ref.trim())
      || new Set(candidate.evidenceRefs).size !== candidate.evidenceRefs.length) {
    fail('证据引用须为 1–8 条非空且不重复的字符串。', 'INVALID_EVIDENCE_REFS');
  }
  if (!Array.isArray(candidate.motifs) || candidate.motifs.length < 1 || candidate.motifs.length > 6
      || candidate.motifs.some(item => typeof item !== 'string' || !item.trim() || item.length > 12)
      || new Set(candidate.motifs).size !== candidate.motifs.length) {
    fail('主要意象须为 1–6 项，每项 1–12 字且不重复。', 'INVALID_MOTIFS');
  }
  if (!ATMOSPHERES.includes(candidate.atmosphere)) fail('氛围不在受控词表中。', 'INVALID_ATMOSPHERE');
  if (candidate.displayName !== undefined
      && (typeof candidate.displayName !== 'string' || candidate.displayName.trim().length > 24)) {
    fail('游境名称须为不超过 24 字的字符串。', 'INVALID_DISPLAY_NAME');
  }
  if (candidate.entryPrompt !== undefined
      && (typeof candidate.entryPrompt !== 'string' || candidate.entryPrompt.trim().length > 80)) {
    fail('入口提示须为不超过 80 字的字符串。', 'INVALID_ENTRY_PROMPT');
  }
  if (candidate.clues !== undefined && (!Array.isArray(candidate.clues) || candidate.clues.length > 8
      || candidate.clues.some(item => typeof item !== 'string' || !item.trim() || item.length > 12)
      || new Set(candidate.clues).size !== candidate.clues.length)) {
    fail('互动线索最多 8 项，每项 1–12 字且不重复。', 'INVALID_CLUES');
  }
  if (candidate.discoveryMode !== undefined && !DISCOVERY_MODES.includes(candidate.discoveryMode)) {
    fail('发现方式无效。', 'INVALID_DISCOVERY_MODE');
  }
}

function validateAuthorDraft(candidate, policy, evidence) {
  if (!isPlainObject(candidate)) validateShape(candidate, policy);
  const normalized = {
    ...clone(candidate),
    displayName: typeof candidate.displayName === 'string' ? candidate.displayName.trim() : '',
    entryPrompt: typeof candidate.entryPrompt === 'string' ? candidate.entryPrompt.trim() : '',
    clues: Array.isArray(candidate.clues) ? clone(candidate.clues) : [],
    discoveryMode: candidate.discoveryMode || 'open'
  };
  const issues = [];
  try {
    validateShape(candidate, policy);
  } catch (error) {
    if (!['INVALID_CLUES', 'INVALID_MOTIFS'].includes(error?.code)) throw error;
    if (error.code === 'INVALID_CLUES' && !Array.isArray(candidate.clues)) throw error;
    if (error.code === 'INVALID_MOTIFS' && !Array.isArray(candidate.motifs)) throw error;
    // AI 草稿的内容型错误必须回到编辑器，而不是整份丢弃；非法项仍禁止采用。
    const values = error.code === 'INVALID_CLUES' ? normalized.clues : normalized.motifs;
    const longValue = values.find(value => typeof value !== 'string' || !value.trim() || Array.from(value).length > 12);
    const duplicateValue = values.find((value, index) => values.indexOf(value) !== index);
    const offending = longValue || duplicateValue || '';
    issues.push({
      field: error.code === 'INVALID_CLUES' ? 'clues' : 'motifs',
      value: offending,
      code: error.code,
      message: offending
        ? `「${offending}」超出 12 字、重复或为空；请删除或替换后再采用。`
        : error.message
    });
  }
  const available = availableEvidenceRefs(evidence);
  for (const ref of normalized.evidenceRefs) {
    if (!available.includes(ref) || !textForEvidenceRef(evidence, ref).trim()) {
      issues.push({ field: 'evidenceRefs', value: ref, code: 'EVIDENCE_REF_NOT_FOUND',
        message: `来源 ${ref} 不在当前真实 Scene 证据中，请重新选择。` });
    }
  }
  const motifEvidence = normalized.motifs.map(value => ({ value, sources: evidenceForValue(value, normalized.evidenceRefs, evidence) }));
  const clueEvidence = normalized.clues.map(value => ({ value, sources: evidenceForValue(value, normalized.evidenceRefs, evidence) }));
  if (policy.requireThemeEvidence !== false
      && !themeHasEvidence(normalized.theme, normalized.evidenceRefs, evidence, motifEvidence, clueEvidence)) {
    issues.push({ field: 'theme', value: normalized.theme, code: 'THEME_NOT_IN_EVIDENCE',
      message: `主题「${normalized.theme}」未精确命中或完整组合自所选真实 Scene 证据词；请修改后再采用。` });
  }
  for (const item of motifEvidence) {
    if (!item.sources.length) {
      issues.push({ field: 'motifs', value: item.value, code: 'MOTIF_NOT_IN_EVIDENCE',
        message: `意象「${item.value}」未出现在所选真实证据中；请删除或替换后再采用。` });
    }
  }
  for (const item of clueEvidence) {
    if (!item.sources.length) {
      issues.push({ field: 'clues', value: item.value, code: 'CLUE_NOT_IN_EVIDENCE',
        message: `线索「${item.value}」未出现在所选真实证据中；请删除或替换后再采用。` });
    }
  }
  if (normalized.entryPrompt) {
    const citedText = normalized.evidenceRefs.map(ref => textForEvidenceRef(evidence, ref)).join('\n');
    for (const entity of entryPromptEntities(normalized.entryPrompt)) {
      if (!citedText.includes(entity)) {
        issues.push({ field: 'entryPrompt', value: entity, code: 'ENTRY_PROMPT_ENTITY_NOT_IN_EVIDENCE',
          message: `入口提示中的「${entity}」像新的地点、建筑或人物，但未出现在所选证据中；请删改后再采用。` });
      }
    }
  }
  return {
    candidate: normalized,
    motifEvidence,
    clueEvidence,
    issues,
    adoptable: issues.length === 0
  };
}

function validateSavedRealmDesign(realmDesign, evidence, parentSceneId) {
  const issues = [];
  for (const blueprint of realmDesign?.authorBlueprints || []) {
    const candidate = {
      passageKey: blueprint.passageKey,
      theme: blueprint.theme,
      titleSuffix: blueprint.titleSuffix,
      parentSceneId,
      dimension: blueprint.dimension,
      scope: blueprint.scope,
      terminal: blueprint.terminal,
      evidenceRefs: clone(blueprint.evidenceRefs),
      motifs: clone(blueprint.motifs),
      atmosphere: blueprint.atmosphere,
      displayName: blueprint.displayName || '',
      entryPrompt: blueprint.entryPrompt || '',
      clues: clone(blueprint.clues || []),
      discoveryMode: blueprint.discoveryMode || 'open'
    };
    const policy = {
      parentSceneId,
      allowedDimensions: [blueprint.dimension],
      scope: 'save',
      terminal: true,
      // 既有手写图纸沿用 P2.7B 保存语义；主题证据闸只属于 AI 作者草稿。
      requireThemeEvidence: false
    };
    try {
      const report = validateAuthorDraft(candidate, policy, evidence);
      for (const issue of report.issues) issues.push({ ...issue, passageKey: blueprint.passageKey });
    } catch (error) {
      issues.push({ field: 'blueprint', value: blueprint.passageKey, passageKey: blueprint.passageKey,
        code: error.code || 'REALM_DESIGN_INVALID', message: error.message });
    }
  }
  return issues;
}

function assertSavedRealmDesign(realmDesign, evidence, parentSceneId) {
  const issues = validateSavedRealmDesign(realmDesign, evidence, parentSceneId);
  if (issues.length) {
    fail(issues[0].message, issues[0].code, 400, { issues });
  }
}

async function callAuthorAssistRealAi({ userId, policy, evidence, previewId, variant = 0 }) {
  assertExternalAIAllowed('terminalRealmAuthorAssistService.preview');
  const AIConfigResolver = require('../utils/aiConfigResolver');
  const settings = await AIConfigResolver.getUserAISettings(userId);
  if (!settings?.apiKey) {
    fail('当前用户没有可用 AI 配置；请先在设置中配置后再生成作者草稿。', 'AI_CONFIG_MISSING', 503, { previewId });
  }
  const timeoutMs = 60000;
  const model = settings.model;
  const apiUrl = String(settings.apiUrl || '').trim().replace(/\/$/, '');
  const endpoint = apiUrl.includes('/chat/completions') ? apiUrl : `${apiUrl}/chat/completions`;
  let provider = 'unknown';
  try { provider = new URL(endpoint).hostname.includes('deepseek') ? 'deepseek' : new URL(endpoint).hostname; } catch (_) { /* 保留 unknown */ }
  const system = [
    '你是终态游境的作者草稿助手。只输出一个 JSON 对象，不输出 Markdown 或解释。',
    `必需字段严格为：${REQUIRED_KEYS.join(',')}；可选字段只能为：${OPTIONAL_KEYS.join(',')}。不得增加其它键。`,
    'passageKey 使用小写字母/数字/连字符；titleSuffix 只能选 回音/旧痕/余光/沉响；atmosphere 只能选 寒/幽/静/明/空。',
    'dimension 只能选 authorTarget.allowedDimensions。',
    'parentSceneId 必须逐字复制 context.parentSceneId；绝不是 passageKey 或 selectedPassageKey，禁止用游境标识代替父场景标识。',
    'theme 必须是不超过 12 字的短主题；可精确命中证据，也可由有出处的完整证据词组合而成，所有组成项必须有出处；不得整句照抄证据。',
    'motifs 与 clues 的每一项必须逐字出现在你引用的 evidenceRefs 材料中；不得虚构来源。',
    'entryPrompt 可以重组已有意象，但不得引入证据外的新地点、建筑或人物。',
    'displayName/entryPrompt/clues/discoveryMode 均可省略；discoveryMode 只能选 open/observe/explore；scope=save，terminal=true。'
  ].join('\n');
  const user = JSON.stringify({
    previewId,
    variant,
    context: {
      parentSceneId: policy.parentSceneId
    },
    authorTarget: {
      passageKey: policy.selectedPassageKey,
      allowedDimensions: clone(policy.allowedDimensions)
    },
    fieldRules: {
      parentSceneId: {
        rule: '必须逐字复制 context.parentSceneId；绝不是 passageKey 或 selectedPassageKey',
        copyFrom: 'context.parentSceneId',
        exactCopy: true,
        forbiddenSources: ['authorTarget.passageKey', 'selectedPassageKey']
      },
      theme: {
        rule: '不超过 12 字的短主题；精确命中证据，或完整组合自有出处证据词；不得整句照抄',
        maxLength: 12,
        shortTheme: true,
        evidenceMode: 'exact-or-complete-composition',
        allowComposition: true,
        requireCompleteParts: true,
        forbidFullSentenceCopy: true
      },
      motifs: {
        rule: '每一项必须逐字出现在所引 evidenceRefs 材料中',
        verbatimFromEvidence: true
      },
      clues: {
        rule: '每一项必须逐字出现在所引 evidenceRefs 材料中',
        verbatimFromEvidence: true
      }
    },
    availableEvidenceRefs: availableEvidenceRefs(evidence),
    evidence
  });
  try {
    const response = await axios.post(endpoint, {
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: 0.4,
      max_tokens: 2400,
      response_format: { type: 'json_object' },
      thinking: { type: 'disabled' }
    }, {
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.apiKey}` },
      timeout: timeoutMs
    });
    const choice = response.data?.choices?.[0];
    const content = choice?.message?.content;
    if (typeof content !== 'string') {
      fail('AI 响应缺少可解析的文本内容，请换一稿重试。', 'INVALID_AI_RESPONSE', 502, { previewId });
    }
    return {
      rawResponse: content,
      provider,
      model: response.data?.model || model,
      requestedModel: model,
      timeoutMs,
      finishReason: choice?.finish_reason ?? null
    };
  } catch (error) {
    if (error instanceof TerminalRealmAuthorAssistError) throw error;
    fail('真实 AI 草稿调用失败，请检查网络与 AI 配置后重试。', 'AI_CALL_FAILED', 502, {
      previewId,
      provider,
      model,
      technicalReason: error.message
    });
  }
}

async function previewAuthorAssist({ userId, policy, evidence, previewId, variant = 0, aiCaller = callAuthorAssistRealAi }) {
  const aiResult = await aiCaller({ userId, policy, evidence, previewId, variant });
  let parsed;
  try {
    parsed = JSON.parse(String(aiResult?.rawResponse ?? ''));
  } catch (_) {
    fail('AI 草稿不是可解析 JSON，请换一稿重试。', 'INVALID_AI_JSON', 400, { previewId });
  }
  return validateAuthorDraft(parsed, policy, evidence);
}

module.exports = {
  AUTHOR_KEYS,
  REQUIRED_KEYS,
  OPTIONAL_KEYS,
  TerminalRealmAuthorAssistError,
  availableEvidenceRefs,
  textForEvidenceRef,
  projectAuthorEvidence,
  buildAuthorDraftPolicy,
  excerpt,
  entryPromptEntities,
  validateAuthorDraft,
  validateSavedRealmDesign,
  assertSavedRealmDesign,
  callAuthorAssistRealAi,
  previewAuthorAssist
};
