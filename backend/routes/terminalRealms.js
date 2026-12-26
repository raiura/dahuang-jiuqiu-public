'use strict';

const express = require('express');
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const productionService = require('../services/terminalRealmProductionService');
const { TerminalRealmProductionError } = productionService;

const router = express.Router();

function requestFields(source, allowed, label) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new TerminalRealmProductionError(`${label} 必须是对象`, 'INVALID_REQUEST', 400);
  }
  const keys = Object.keys(source).sort();
  const expected = [...allowed].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    throw new TerminalRealmProductionError(
      `${label} 字段必须严格为 ${allowed.join(',')}`,
      'INVALID_REQUEST_FIELDS',
      400
    );
  }
  for (const field of allowed) {
    if (typeof source[field] !== 'string' || !source[field].trim()) {
      throw new TerminalRealmProductionError(`${field} 必须是非空字符串`, 'INVALID_REQUEST', 400);
    }
  }
  return Object.fromEntries(allowed.map(field => [field, source[field]]));
}

function errorResponse(res, error) {
  if (error instanceof TerminalRealmProductionError || (error?.code && error?.status)) {
    return ResponseUtil.error(res, error.message, error.status || 500, {
      code: error.code || 'TERMINAL_REALM_ERROR',
      ...(error.blueprintId ? { blueprintId: error.blueprintId } : {}),
      ...(error.activationId ? { activationId: error.activationId } : {}),
      ...(error.realmId ? { realmId: error.realmId } : {})
    });
  }
  Logger.error('[TerminalRealms] 正式服务异常:', error);
  return ResponseUtil.error(res, '终态游境正式服务异常', 500, { code: 'TERMINAL_REALM_PRODUCTION_ERROR' });
}

function success(res, data, status = 200) {
  if (status !== 200) res.status(status);
  return ResponseUtil.success(res, data);
}

router.post('/blueprint/generate', async (req, res) => {
  try {
    const legacyRollback = process.env.TERMINAL_REALM_LEGACY_POLICY_ROLLBACK === '1';
    if (!legacyRollback) {
      return ResponseUtil.error(res, '旧正式玩家出图口已归并；请从六观观签显式探寻', 410, { code: 'USE_REALM_EXPLORE' });
    }
    const allowed = legacyRollback
      ? ['saveId', 'parentSceneId', 'policyId', 'requestId']
      : ['saveId', 'parentSceneId', 'requestId'];
    const body = requestFields(req.body, allowed, 'generate');
    const result = await productionService.generate({ userId: req.userId, ...body });
    return success(res, result, result.status === 'generating' ? 202 : 200);
  } catch (error) {
    return errorResponse(res, error);
  }
});

router.post('/blueprint/activate', async (req, res) => {
  try {
    if (process.env.TERMINAL_REALM_LEGACY_POLICY_ROLLBACK !== '1') {
      return ResponseUtil.error(res, '旧正式玩家激活口已归并；请从六观观签显式探寻', 410, { code: 'USE_REALM_EXPLORE' });
    }
    const body = requestFields(req.body, ['blueprintId'], 'activate');
    const result = await productionService.activate({ userId: req.userId, ...body });
    return success(res, result);
  } catch (error) {
    return errorResponse(res, error);
  }
});

router.get('/blueprint/state', async (req, res) => {
  try {
    const query = requestFields(req.query, ['blueprintId'], 'state');
    const result = await productionService.blueprintState({ userId: req.userId, ...query });
    return success(res, result);
  } catch (error) {
    return errorResponse(res, error);
  }
});

router.get('/available', async (req, res) => {
  try {
    const query = requestFields(req.query, ['saveId', 'parentSceneId'], 'available');
    const result = await productionService.available({ userId: req.userId, ...query });
    return success(res, result);
  } catch (error) {
    return errorResponse(res, error);
  }
});

router.get('/signs', async (req, res) => {
  try {
    const query = requestFields(req.query, ['saveId', 'parentSceneId'], 'signs');
    const result = await productionService.signs({ userId: req.userId, ...query });
    return success(res, result);
  } catch (error) {
    return errorResponse(res, error);
  }
});

router.post('/observe', async (req, res) => {
  try {
    const body = requestFields(req.body, ['saveId', 'parentSceneId', 'dimension'], 'observe');
    const result = await productionService.observe({ userId: req.userId, ...body });
    return success(res, result);
  } catch (error) {
    return errorResponse(res, error);
  }
});

router.post('/explore', async (req, res) => {
  try {
    const body = requestFields(req.body, ['saveId', 'parentSceneId', 'dimension', 'requestId'], 'explore');
    const result = await productionService.explore({ userId: req.userId, ...body });
    return success(res, result, result.status === 'generating' ? 202 : 200);
  } catch (error) {
    return errorResponse(res, error);
  }
});

router.post('/hint', async (req, res) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw new TerminalRealmProductionError('hint 必须是对象', 'INVALID_REQUEST', 400);
    }
    const keys = Object.keys(req.body).sort();
    const expected = ['dimension', 'message', 'parentSceneId', 'responseText', 'saveId'].sort();
    if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
      throw new TerminalRealmProductionError('hint 字段必须严格为 saveId,parentSceneId,message,responseText,dimension', 'INVALID_REQUEST_FIELDS', 400);
    }
    const result = await productionService.hint({ userId: req.userId, ...req.body });
    return success(res, result);
  } catch (error) {
    return errorResponse(res, error);
  }
});

function realmHandler(action) {
  return async (req, res) => {
    try {
      const fields = ['saveId', 'parentSceneId', 'passageKey'];
      if (action === 'continue' && Object.prototype.hasOwnProperty.call(req.body || {}, 'message')) fields.push('message');
      const body = requestFields(req.body, fields, action);
      const input = { userId: req.userId, ...body };
      const result = action === 'enter'
        ? await productionService.enter(input)
        : action === 'read'
          ? await productionService.read(input)
          : action === 'continue'
            ? await productionService.continueExploration(input)
            : action === 'seal'
              ? await productionService.sealExploration(input)
            : await productionService.leave(input);
      const generating = action === 'enter' && ['activated', 'exploring'].includes(result.persistentState)
        && result.generationState === 'running' && !result.failed;
      return success(res, result, generating ? 202 : 200);
    } catch (error) {
      return errorResponse(res, error);
    }
  };
}

router.post('/enter', realmHandler('enter'));
router.post('/read', realmHandler('read'));
router.post('/continue', realmHandler('continue'));
router.post('/seal', realmHandler('seal'));
router.post('/leave', realmHandler('leave'));

router.get('/state', async (req, res) => {
  try {
    const keys = Object.keys(req.query || {}).sort();
    const saveOnly = keys.length === 1 && keys[0] === 'saveId';
    const query = requestFields(
      req.query,
      saveOnly ? ['saveId'] : ['saveId', 'parentSceneId', 'passageKey'],
      'state'
    );
    const result = saveOnly
      ? await productionService.state({ userId: req.userId, ...query })
      : await productionService.read({ userId: req.userId, ...query });
    return success(res, result);
  } catch (error) {
    return errorResponse(res, error);
  }
});

module.exports = router;
module.exports.__test = { requestFields, service: productionService };
