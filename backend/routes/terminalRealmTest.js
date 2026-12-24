'use strict';

const express = require('express');
const ResponseUtil = require('../utils/response');
const {
  TerminalRealmService,
  TerminalRealmMemoryStore,
  TerminalRealmError,
  stableKey
} = require('../services/terminalRealmService');

const router = express.Router();
const store = new TerminalRealmMemoryStore();
const generatorCalls = new Map();

const GAME_ID = 'dahuang-jiuqiu-v3';
const PARENT_SCENE_ID = 'dahuang/jiuqiu/qingqiu/luoxing/xijianchi';
const TEST_USER_ID = 'user-terminal-realm-test';
const OWNED_SAVES = new Map([
  ['save-terminal-main', { saveId: 'save-terminal-main', userId: TEST_USER_ID, gameId: GAME_ID }],
  ['save-terminal-fail', { saveId: 'save-terminal-fail', userId: TEST_USER_ID, gameId: GAME_ID }],
  ['save-terminal-other', { saveId: 'save-terminal-other', userId: TEST_USER_ID, gameId: GAME_ID }],
  ['save-terminal-other-user', { saveId: 'save-terminal-other-user', userId: 'user-terminal-other', gameId: GAME_ID }]
]);

function passageFor(passageId, parentSceneId = PARENT_SCENE_ID) {
  if (passageId !== 'sword-rift' && passageId !== 'fail_once') return null;
  return {
    passageId,
    parentSceneId,
    dimension: '地底',
    title: passageId === 'fail_once' ? '失败重试夹隙' : '沉剑裂隙',
    enabled: true,
    scope: 'save',
    terminal: true
  };
}

async function resolveOwnedSave({ userId, saveId }) {
  const owned = OWNED_SAVES.get(saveId);
  if (!owned || owned.userId !== userId) return null;
  return { ...owned };
}

async function resolvePassage({ gameId, parentSceneId, passageId }) {
  if (gameId !== GAME_ID || parentSceneId !== PARENT_SCENE_ID) return null;
  return passageFor(passageId, parentSceneId);
}

async function isPublicScene({ gameId, parentSceneId }) {
  return gameId === GAME_ID && parentSceneId === PARENT_SCENE_ID;
}

function evidenceFor(passageId) {
  return {
    gameId: GAME_ID,
    description: passageId === 'fail_once'
      ? '石隙只容一人侧身，苔下旧纹与洗剑池水痕相接。'
      : '洗剑池水面无波，石隙下只余旧剑与青苔。',
    sixViews: [{ dimension: '地底', text: '石隙向下，水光照见旧剑。' }],
    sixViewPrompt: 'off',
    history: '旧谱原文：沉剑于此，未记二楼，也未记密室。',
    children: [],
    unknowns: ['剑主姓名不详'],
    sourceRefs: ['description', 'history']
  };
}

function successText({ passage, evidence }) {
  const lines = [
    `【${passage.title}】首次生成并封存`,
    evidence.description,
    `旧痕原文：${evidence.history}`
  ];
  for (const view of evidence.sixViews) lines.push(`六观：${JSON.stringify(view)}`);
  lines.push('此境已到终态；此后只读，不再增象。');
  return lines.join('\n');
}

function generatorFor(fixture) {
  return async ({ passage, evidence, identity }) => {
    const key = stableKey(identity);
    const count = (generatorCalls.get(key) || 0) + 1;
    generatorCalls.set(key, count);
    if (fixture === 'fail_once' && count === 1) {
      throw new Error('fail_once 固定首次失败');
    }
    return successText({ passage, evidence });
  };
}

function serviceFor(fixture) {
  return new TerminalRealmService({
    store,
    generator: generatorFor(fixture),
    resolveOwnedSave,
    resolvePassage,
    isPublicScene
  });
}

function withStats(result) {
  const key = stableKey(result);
  return {
    ...result,
    view: result.view || (result.state === 'latent' ? 'parent' : 'realm'),
    generatorCalls: generatorCalls.get(key) || 0
  };
}

// 生产判定只信服务端环境；此分支先于测试头、body 与任何服务调用。
router.use((req, res, next) => {
  if (process.env.NODE_ENV === 'production') {
    return ResponseUtil.error(res, 'Not Found', 404);
  }
  if (req.get('x-test-tools') !== '1') {
    return ResponseUtil.error(res, '测试工具未开启', 403, { code: 'TEST_TOOLS_REQUIRED' });
  }
  return next();
});

function handle(action, method) {
  return async (req, res) => {
    try {
      const { userId, saveId, parentSceneId = PARENT_SCENE_ID, passageId = 'sword-rift' } = req.body || {};
      const fixture = passageId === 'fail_once' ? 'fail_once' : 'normal';
      if (!['sword-rift', 'fail_once'].includes(passageId)) {
        return ResponseUtil.error(res, '未知测试 passage', 400, { code: 'UNKNOWN_FIXTURE' });
      }
      const input = { userId, saveId, parentSceneId, passageId };
      if (action === 'enter') input.evidence = evidenceFor(passageId);
      const result = await serviceFor(fixture)[method](input);
      return ResponseUtil.success(res, withStats(result));
    } catch (error) {
      if (error instanceof TerminalRealmError) {
        return ResponseUtil.error(res, error.message, error.status, { code: error.code });
      }
      return ResponseUtil.error(res, '终态游境测试服务异常', 500, { code: 'TERMINAL_REALM_TEST_ERROR' });
    }
  };
}

router.post('/enter', handle('enter', 'enter'));
router.post('/read', handle('read', 'read'));
router.post('/continue', handle('continue', 'continueExploration'));
router.post('/leave', handle('leave', 'leave'));
router.get('/status', (_req, res) => ResponseUtil.success(res, { available: true, testTool: true }));

module.exports = router;
module.exports.__test = {
  store,
  generatorCalls,
  OWNED_SAVES,
  GAME_ID,
  PARENT_SCENE_ID,
  TEST_USER_ID
};
