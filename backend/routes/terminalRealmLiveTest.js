'use strict';

const express = require('express');
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const { UserSave, Scene } = require('../models');
const {
  TerminalRealmService,
  TerminalRealmMemoryStore,
  TerminalRealmError,
  stableKey
} = require('../services/terminalRealmService');
const blueprintService = require('../services/terminalRealmBlueprintService');

const router = express.Router();
const store = new TerminalRealmMemoryStore();
const generatorCalls = [];

const GAME_ID = 'dahuang-jiuqiu-v3';
const PARENT_SCENE_ID = 'dahuang/jiuqiu/qingqiu/luoxing/xijianchi';
const PASSAGE_ID = 'sword-rift';
const REQUEST_KEYS = ['saveId', 'parentSceneId', 'passageId'];
const SOURCE_REFS = ['description', 'sixViews', 'history', 'children'];

const PASSAGES = new Map([
  [JSON.stringify([GAME_ID, PARENT_SCENE_ID, PASSAGE_ID]), {
    passageId: PASSAGE_ID,
    parentSceneId: PARENT_SCENE_ID,
    dimension: '地底',
    title: '沉剑裂隙',
    enabled: true,
    scope: 'save',
    terminal: true
  }]
]);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * 生产 404、非生产缺测试头 403 必须先于认证，避免把能力探测变成 401。
 * server.js 只在 live 前缀挂此闸与 verifyToken；P0 固定夹具路由不受影响。
 */
function accessGuard(req, res, next) {
  if (process.env.NODE_ENV === 'production') {
    return ResponseUtil.error(res, 'Not Found', 404);
  }
  if (req.get('x-test-tools') !== '1') {
    return ResponseUtil.error(res, '测试工具未开启', 403, { code: 'TEST_TOOLS_REQUIRED' });
  }
  return next();
}

async function resolveOwnedSave({ userId, saveId }) {
  const owned = await UserSave.findOne({ _id: saveId, userId })
    .select('_id userId gameId')
    .lean();
  if (!owned || !owned.gameId) return null;
  return {
    saveId: String(owned._id),
    userId: owned.userId,
    gameId: owned.gameId
  };
}

async function resolvePassage({ gameId, parentSceneId, passageId, saveId }) {
  const passage = PASSAGES.get(JSON.stringify([gameId, parentSceneId, passageId]));
  if (passage) return clone(passage);
  if (!saveId) return null;
  return blueprintService.resolvePassage({ saveId, parentSceneId, passageId });
}

async function isPublicScene({ gameId, parentSceneId }) {
  const scene = await Scene.findOne({
    gameId,
    sceneId: parentSceneId,
    deprecated: { $ne: true }
  }).select('_id').lean();
  return Boolean(scene);
}

function projectSixViews(scene) {
  const views = Array.isArray(scene.sixViews) ? scene.sixViews : [];
  return views.map(view => ({
    dimension: typeof view?.dimension === 'string' ? view.dimension : '',
    description: typeof view?.description === 'string' ? view.description : ''
  }));
}

/**
 * 真实证据只在这里逐字段投影。公开六观先完整取出；off 仅清生成入参的 sixViews，
 * 不改 Scene 本身，也不丢 description/history/children/sourceRefs。
 */
async function projectEvidenceFromRealScene({ gameId, parentSceneId }) {
  const scene = await Scene.findOne({
    gameId,
    sceneId: parentSceneId,
    deprecated: { $ne: true }
  }).select('description sixViews sixViewPrompt historicalAura').lean();
  if (!scene) {
    throw new TerminalRealmError('公共 Scene 不存在', 'PUBLIC_SCENE_NOT_FOUND', 404);
  }

  const children = await Scene.find({
    gameId,
    parentRef: parentSceneId,
    deprecated: { $ne: true }
  }).select('sceneId sceneName -_id').sort({ sceneId: 1 }).lean();

  const sixViewPrompt = scene.sixViewPrompt === 'on' ? 'on' : 'off';
  const publicSixViews = projectSixViews(scene);
  return {
    gameId,
    description: typeof scene.description === 'string' ? scene.description : '',
    sixViews: sixViewPrompt === 'on' ? publicSixViews : [],
    sixViewPrompt,
    history: typeof scene.historicalAura?.description === 'string'
      ? scene.historicalAura.description
      : '',
    children: children.map(child => ({
      sceneId: typeof child.sceneId === 'string' ? child.sceneId : '',
      sceneName: typeof child.sceneName === 'string' ? child.sceneName : ''
    })),
    unknowns: [],
    sourceRefs: [...SOURCE_REFS]
  };
}

function buildSealedText({ passage, evidence }) {
  const lines = [
    `【${passage.title}】首次生成并封存`,
    evidence.description
  ];
  if (evidence.history) lines.push(`旧痕原文：${evidence.history}`);
  for (const view of evidence.sixViews) {
    lines.push(`六观·${view.dimension}：${view.description}`);
  }
  for (const child of evidence.children) {
    lines.push(`正式子场景：${child.sceneName}（${child.sceneId}）`);
  }
  lines.push('此境已到终态；此后只读，不再增象。');
  return lines.join('\n');
}

async function generator(input) {
  // 固定 sword-rift 永远走原生成器，动态图纸不得污染固定入口。
  if (input?.passage?.passageId === 'sword-rift') {
    generatorCalls.push(clone(input));
    return buildSealedText(input);
  }
  const identity = {
    saveId: input.identity.saveId,
    parentSceneId: input.identity.parentSceneId,
    passageId: input.identity.passageId
  };
  const blueprint = blueprintService.getBlueprintForPassage(identity);
  if (!blueprint) {
    generatorCalls.push(clone(input));
    return buildSealedText(input);
  }

  const generatorAttempt = blueprintService.nextGeneratorAttempt(blueprint.blueprintId);
  // 图纸、证据快照与正文必须同源；enter 仅在 digest 相符时走到这里。
  const blueprintEvidence = blueprintService.getEvidenceForPassage(identity) || input.evidence;
  const enriched = { ...input, evidence: clone(blueprintEvidence), blueprint };
  generatorCalls.push(clone(enriched));
  const logBase = {
    blueprintId: blueprint.blueprintId,
    saveId: blueprint.saveId,
    parentSceneId: blueprint.parentSceneId,
    policyId: blueprint.policyId,
    evidenceDigest: blueprint.evidenceDigest,
    passageKey: blueprint.passage.passageId,
    localRealmId: input.identity.localRealmId,
    generatorAttempt
  };
  blueprintService.logger.append({ ...logBase, stage: '游境-生成', result: 'started', reasonCode: null, durationMs: 0 });
  try {
    const sealedText = buildSealedText({
      ...input,
      evidence: enriched.evidence,
      passage: blueprint.passage
    });
    const withMotifs = [
      sealedText,
      `图纸气息：${blueprint.atmosphere}`,
      `图纸意象：${blueprint.motifs.join('、')}`
    ].join('\n');
    blueprintService.logger.append({ ...logBase, stage: '游境-生成', result: 'generated', reasonCode: null, durationMs: 0 });
    return withMotifs;
  } catch (error) {
    blueprintService.logger.append({ ...logBase, stage: '游境-生成', result: 'failed', reasonCode: 'GENERATOR_FAILED', durationMs: 0 });
    throw error;
  }
}

function serviceFor() {
  return new TerminalRealmService({
    store,
    // 经导出属性间接调用，Jest 可对真实生成器做 spy；生产仍是同一确定性函数。
    generator: (...args) => module.exports.__test.generator(...args),
    resolveOwnedSave,
    resolvePassage,
    isPublicScene,
    saveAwarePassageResolver: true
  });
}

function blueprintForResult(result) {
  if (!result?.saveId || !result?.parentSceneId || !result?.passageId) return null;
  return blueprintService.getBlueprintForPassage({
    saveId: result.saveId,
    parentSceneId: result.parentSceneId,
    passageId: result.passageId
  });
}

function logBlueprintLifecycle(result) {
  const blueprint = blueprintForResult(result);
  if (!blueprint) return;
  let stage = null;
  if (result.generated === true && result.persistentState === 'sealed') stage = '游境-封存';
  else if (result.mode === 'revisit') stage = '游境-回访';
  if (!stage) return;
  blueprintService.logger.append({
    blueprintId: blueprint.blueprintId,
    saveId: blueprint.saveId,
    parentSceneId: blueprint.parentSceneId,
    policyId: blueprint.policyId,
    stage,
    result: stage === '游境-封存' ? 'sealed' : 'revisit',
    reasonCode: null,
    durationMs: 0,
    evidenceDigest: blueprint.evidenceDigest,
    passageKey: blueprint.passage.passageId,
    localRealmId: result.localRealmId,
    generatorAttempt: result.generated === true ? blueprintService.registry.generatorAttempts.get(blueprint.blueprintId) || null : null
  });
}

function withStats(result) {
  const key = stableKey(result);
  const passage = PASSAGES.get(JSON.stringify([
    result.gameId,
    result.parentSceneId,
    result.passageId
  ])) || blueprintService.resolvePassage({
    saveId: result.saveId,
    parentSceneId: result.parentSceneId,
    passageId: result.passageId
  });
  return {
    ...result,
    passage: passage ? {
      passageId: passage.passageId,
      dimension: passage.dimension,
      title: passage.title
    } : null,
    view: result.view || (result.state === 'latent' ? 'parent' : 'realm'),
    generatorCalls: generatorCalls.filter(call => stableKey(call.identity) === key).length
  };
}

function requestFields(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new TerminalRealmError('请求必须是对象', 'INVALID_REQUEST', 400);
  }
  const keys = Object.keys(source).sort();
  const expected = [...REQUEST_KEYS].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    throw new TerminalRealmError(
      '请求字段必须严格为 saveId,parentSceneId,passageId',
      'INVALID_REQUEST_FIELDS',
      400
    );
  }
  for (const field of REQUEST_KEYS) {
    if (typeof source[field] !== 'string' || !source[field].trim()) {
      throw new TerminalRealmError(`${field} 必须是非空字符串`, 'INVALID_REQUEST', 400);
    }
  }
  return {
    saveId: source.saveId,
    parentSceneId: source.parentSceneId,
    passageId: source.passageId
  };
}

function inputFrom(req, source) {
  return {
    // 唯一身份权威是 verifyToken 的产出；body/query 不允许出现 userId。
    userId: req.userId,
    ...requestFields(source)
  };
}

function errorResponse(res, error) {
  if (error instanceof TerminalRealmError) {
    return ResponseUtil.error(res, error.message, error.status, { code: error.code });
  }
  if (error instanceof blueprintService.TerminalRealmBlueprintError) {
    return ResponseUtil.error(res, error.message, error.status, {
      code: error.code,
      ...(error.blueprintId ? { blueprintId: error.blueprintId } : {})
    });
  }
  Logger.error('[TerminalRealmLiveTest] 服务异常:', error);
  return ResponseUtil.error(res, '终态游境 live 测试服务异常', 500, {
    code: 'TERMINAL_REALM_LIVE_TEST_ERROR'
  });
}

function handle(action, method) {
  return async (req, res) => {
    try {
      const input = inputFrom(req, req.body);
      if (action === 'enter') {
        // 先验档再读 Scene，非 owner 不会借证据查询探测他档场景。
        const owned = await resolveOwnedSave(input);
        if (!owned) {
          throw new TerminalRealmError('存档不存在或不属于当前用户', 'OWNED_SAVE_NOT_FOUND', 404);
        }
        input.evidence = await projectEvidenceFromRealScene({
          gameId: owned.gameId,
          parentSceneId: input.parentSceneId
        });
        blueprintService.assertEvidenceForEnter(input, input.evidence);
      }
      const result = await serviceFor()[method](input);
      logBlueprintLifecycle(result);
      return ResponseUtil.success(res, withStats(result));
    } catch (error) {
      return errorResponse(res, error);
    }
  };
}

router.post('/enter', handle('enter', 'enter'));
router.post('/read', handle('read', 'read'));
router.post('/continue', handle('continue', 'continueExploration'));
router.post('/leave', handle('leave', 'leave'));

router.get('/state', async (req, res) => {
  try {
    const input = inputFrom(req, req.query);
    const result = await serviceFor().read(input);
    logBlueprintLifecycle(result);
    return ResponseUtil.success(res, withStats(result));
  } catch (error) {
    if (error instanceof TerminalRealmError && error.code === 'PASSAGE_NOT_FOUND') {
      return ResponseUtil.success(res, {
        action: 'read',
        mode: 'no_passage',
        state: 'no_passage',
        persistentState: 'latent',
        localRealmId: null,
        sealedText: null,
        passage: null,
        view: 'parent',
        generatorCalls: 0,
        terminal: true,
        testTool: true
      });
    }
    return errorResponse(res, error);
  }
});

module.exports = router;
module.exports.accessGuard = accessGuard;
module.exports.__test = {
  store,
  generatorCalls,
  PASSAGES,
  GAME_ID,
  PARENT_SCENE_ID,
  PASSAGE_ID,
  resolveOwnedSave,
  resolvePassage,
  isPublicScene,
  projectEvidenceFromRealScene,
  projectSixViews,
  generator
};
