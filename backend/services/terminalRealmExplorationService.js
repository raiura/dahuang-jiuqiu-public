'use strict';

const MAX_EXPLORATION_TURNS = 20;

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function textForEvidenceRef(evidence, ref) {
  if (ref === 'description') return typeof evidence?.description === 'string' ? evidence.description : '';
  if (ref === 'historicalAura.description') return typeof evidence?.history === 'string' ? evidence.history : '';
  if (ref === 'children') return Array.isArray(evidence?.children) ? clone(evidence.children) : [];
  if (typeof ref === 'string' && ref.startsWith('sixViews.')) {
    const dimension = ref.slice('sixViews.'.length);
    const view = (Array.isArray(evidence?.sixViews) ? evidence.sixViews : [])
      .find(item => item?.dimension === dimension);
    return typeof view?.description === 'string' ? view.description : '';
  }
  return '';
}

function evidenceRefsFor(realm, blueprint) {
  const declared = blueprint?.candidate?.evidenceRefs || realm?.passage?.evidenceRefs;
  if (Array.isArray(declared) && declared.length) return [...new Set(declared)];
  const fallback = ['description', `sixViews.${realm?.passage?.dimension || ''}`, 'historicalAura.description'];
  return fallback.filter(ref => {
    const value = textForEvidenceRef(realm?.evidence, ref);
    return typeof value === 'string' ? value.trim() : value.length > 0;
  });
}

function projectEvidence(realm, blueprint) {
  const evidence = {};
  for (const ref of evidenceRefsFor(realm, blueprint)) {
    const value = textForEvidenceRef(realm?.evidence, ref);
    if ((typeof value === 'string' && value.trim()) || (Array.isArray(value) && value.length)) evidence[ref] = value;
  }
  return evidence;
}

function buildExplorationPrompt({ kind, realm, blueprint, input = '' }) {
  const exploration = realm?.exploration || {};
  return JSON.stringify({
    action: kind,
    passage: {
      title: realm?.passage?.title || realm?.passageKey || '',
      dimension: realm?.passage?.dimension || '',
      motifs: clone(realm?.motifs || []),
      atmosphere: realm?.atmosphere || ''
    },
    evidence: projectEvidence(realm, blueprint),
    exploration: {
      openingText: exploration.openingText || '',
      turns: clone(exploration.turns || [])
    },
    ...(kind === 'turn' ? { input: String(input || '') } : {})
  });
}

function systemPromptFor(kind) {
  const shared = [
    '你是档内游境导演。只输出玩家所见的中文叙事正文，不输出 JSON、Markdown 代码栏、字段名或规则说明。',
    '只能使用给定 passage、Scene 证据与既有 openingText/turns；不得改公共 Scene、位置或时辰，不得写入普通对话珠，不得把未提供的 NPC 拉入此境。'
  ];
  if (kind === 'opening') {
    return [...shared, '写首次进入此境的开场，不重置既有设定，不替玩家决定后续行动；不超过 1200 字。'].join('\n');
  }
  if (kind === 'turn') {
    return [...shared, '承接 openingText、全部 turns 与本次 input 续写，不重开、不抹除既有互动，不替玩家执行珍藏；不超过 1200 字。'].join('\n');
  }
  return [...shared, '把 openingText 与全部 turns 凝为固定的 sealedText 终章，保留玩家行动及其结果，不再开启新互动；不超过 3000 字。'].join('\n');
}

class TerminalRealmExplorationError extends Error {
  constructor(message, code, status = 400) {
    super(message);
    this.name = 'TerminalRealmExplorationError';
    this.code = code;
    this.status = status;
  }
}

class TerminalRealmExplorationService {
  constructor(options = {}) {
    this.resolveSettings = options.resolveSettings || (async userId => {
      const AIConfigResolver = require('../utils/aiConfigResolver');
      return AIConfigResolver.getUserAISettings(userId);
    });
    this.callAI = options.callAI || (async ({ prompt, settings, systemPrompt, maxTokens, saveId }) => {
      const DialogueService = require('./dialogueService');
      return DialogueService.callAIAPI(prompt, settings, 'realmExploration', { saveId }, {
        systemPrompt,
        maxTokens,
        timeoutMs: 90000
      });
    });
  }

  async generate({ kind, userId, realm, blueprint, input = '' }) {
    if (!['opening', 'turn', 'seal'].includes(kind)) {
      throw new TerminalRealmExplorationError('未知游境互动 AI 动作', 'INVALID_EXPLORATION_ACTION', 400);
    }
    const settings = await this.resolveSettings(userId);
    if (!settings?.apiKey) {
      throw new TerminalRealmExplorationError('当前用户没有可用 AI 配置；请先配置后再探索此境。', 'AI_CONFIG_MISSING', 503);
    }
    const prompt = buildExplorationPrompt({ kind, realm, blueprint, input });
    let content;
    try {
      content = await this.callAI({
        prompt,
        settings,
        systemPrompt: systemPromptFor(kind),
        maxTokens: kind === 'seal' ? 3200 : 1600,
        saveId: realm?.saveId || ''
      });
    } catch (error) {
      if (error?.code && error?.status) throw error;
      throw new TerminalRealmExplorationError(error?.message || '真实 AI 游境互动调用失败', 'AI_CALL_FAILED', 502);
    }
    const text = typeof content === 'string' ? content.trim() : '';
    const maxLength = kind === 'seal' ? 12000 : (kind === 'opening' ? 4000 : 3000);
    if (!text || text.length > maxLength) {
      throw new TerminalRealmExplorationError(
        !text ? 'AI 未返回可用的游境正文' : 'AI 游境正文超出本动作契约上限',
        'INVALID_AI_RESPONSE',
        502
      );
    }
    try {
      require('../utils/probeLogger').probe('游境-互动AI',
        `档=${realm?.saveId || '-'} 境=${realm?.localRealmId || '-'} 动作=${kind} 结果=成功 轮=${realm?.exploration?.turns?.length || 0} 链=callAIAPI 导演=realmExploration`);
    } catch (_) { /* 探针静默 */ }
    return text;
  }
}

module.exports = {
  MAX_EXPLORATION_TURNS,
  TerminalRealmExplorationError,
  TerminalRealmExplorationService,
  buildExplorationPrompt,
  systemPromptFor,
  projectEvidence
};
