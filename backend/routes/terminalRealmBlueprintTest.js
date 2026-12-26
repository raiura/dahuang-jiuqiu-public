'use strict';

const express = require('express');
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const liveRouter = require('./terminalRealmLiveTest');
const blueprintService = require('../services/terminalRealmBlueprintService');
const { TerminalRealmBlueprintError } = blueprintService;

const router = express.Router();
const GENERATE_KEYS = ['saveId', 'parentSceneId', 'policyId'];

function requestFields(source, allowed, label) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new TerminalRealmBlueprintError(`${label} 必须是对象`, 'INVALID_REQUEST', 400);
  }
  const keys = Object.keys(source).sort();
  const expected = [...allowed].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    throw new TerminalRealmBlueprintError(
      `${label} 字段必须严格为 ${allowed.join(',')}`,
      'INVALID_REQUEST_FIELDS',
      400
    );
  }
  for (const field of allowed) {
    if (typeof source[field] !== 'string' || !source[field].trim()) {
      throw new TerminalRealmBlueprintError(`${field} 必须是非空字符串`, 'INVALID_REQUEST', 400);
    }
  }
  return Object.fromEntries(allowed.map(field => [field, source[field]]));
}

function dependencies() {
  return {
    resolveOwnedSave: liveRouter.__test.resolveOwnedSave,
    projectEvidence: liveRouter.__test.projectEvidenceFromRealScene,
    aiCaller: module.exports.__test.aiCaller
  };
}

function errorResponse(res, error) {
  if (error instanceof TerminalRealmBlueprintError) {
    return ResponseUtil.error(res, error.message, error.status, {
      code: error.code,
      ...(error.blueprintId ? { blueprintId: error.blueprintId } : {})
    });
  }
  Logger.error('[TerminalRealmBlueprintTest] 服务异常:', error);
  return ResponseUtil.error(res, 'AI 图纸测试服务异常', 500, {
    code: 'TERMINAL_REALM_BLUEPRINT_TEST_ERROR'
  });
}

router.post('/generate', async (req, res) => {
  try {
    const body = requestFields(req.body, GENERATE_KEYS, 'generate');
    const result = await blueprintService.generate({
      userId: req.userId,
      ...body
    }, dependencies());
    return ResponseUtil.success(res, result);
  } catch (error) {
    return errorResponse(res, error);
  }
});

router.post('/activate', async (req, res) => {
  try {
    const body = requestFields(req.body, ['blueprintId'], 'activate');
    const result = await blueprintService.activate({
      userId: req.userId,
      ...body
    }, dependencies());
    return ResponseUtil.success(res, result);
  } catch (error) {
    return errorResponse(res, error);
  }
});

router.get('/state', async (req, res) => {
  try {
    const query = requestFields(req.query, ['blueprintId'], 'state');
    const result = await blueprintService.state({
      userId: req.userId,
      ...query
    }, dependencies());
    blueprintService.logger.append({
      blueprintId: result.blueprintId,
      saveId: result.saveId,
      parentSceneId: result.parentSceneId,
      policyId: result.policyId,
      stage: '图纸-侦察',
      result: result.status,
      reasonCode: result.rejectedReason,
      durationMs: 0,
      evidenceDigest: result.evidenceDigest,
      passageKey: result.passage?.passageId || result.candidate?.passageKey
    });
    return ResponseUtil.success(res, result);
  } catch (error) {
    return errorResponse(res, error);
  }
});

module.exports = router;
module.exports.accessGuard = liveRouter.accessGuard;
module.exports.__test = {
  aiCaller: blueprintService.callRealAi,
  service: blueprintService,
  registry: blueprintService.registry,
  requestFields,
  POLICIES: blueprintService.POLICIES,
  POLICY_ID: blueprintService.POLICY_ID,
  PARENT_SCENE_ID: blueprintService.PARENT_SCENE_ID,
  PASSAGE_KEY: blueprintService.PASSAGE_KEY
};
