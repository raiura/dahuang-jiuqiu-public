const express = require('express');
const router = express.Router();
const { UserCharacter, UserSave } = require('../models');
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const HexagramDeriver = require('../services/hexagramDeriver');
const AIConfigResolver = require('../utils/aiConfigResolver');
const BaziEngine = require('../services/baziEngine');
const saveStateService = require('../services/saveStateService');
const AcquiredObservationTracker = require('../services/acquiredObservationTracker');
const ObservationCondensationService = require('../services/observationCondensationService');

/**
 * Phase B.1.2 · 观法测试推导先天
 * POST /api/user-character-observation/derive-congenital
 *
 * 输入:
 * {
 *   testVector: { 乾: 2.1, 坤: 0.8, 震: 1.5, ... },
 *   supplementDescription: "玩家补充描述（可选）",
 *   aiSettings: { apiUrl: "...", model: "...", apiKey: "..." }
 * }
 *
 * 输出:
 * {
 *   congenital: { hexagram, hexagramText, sixYao, objectAnchors },
 *   observationProtocol: { language, senses, timeSense, heatLeak, coldShell, ... },
 *   derivationMethod: "test_vector" | "test_vector+ai"
 * }
 */
router.post('/derive-congenital', async (req, res) => {
  try {
    const { testVector, supplementDescription, aiSettings: clientAiSettings } = req.body;

    Logger.info('[UserCharacterObs] POST /derive-congenital');

    if (!testVector || typeof testVector !== 'object') {
      return ResponseUtil.error(res, 'testVector 参数不能为空', 400);
    }

    // 1. 向量 → 先天结构
    const congenital = HexagramDeriver.deriveCongenitalFromVector(testVector);
    if (!congenital) {
      return ResponseUtil.error(res, '无法从 testVector 推导卦象', 400);
    }

    let derivationMethod = 'test_vector';

    // 2. 解析 AI 配置：优先使用前端传入，否则自动从用户配置 / 全局配置 / 环境变量获取
    let aiSettings = clientAiSettings;
    if (!aiSettings?.apiKey || !aiSettings?.apiUrl || !aiSettings?.model) {
      // ★AICFG-G1（R-1）：全仓鉴权中间件只设 req.userId（middleware/auth.js:28/:54），
      //   旧写法 req.user?.userId 恒 undefined ⇒ resolver 用户级永远跳过。
      aiSettings = await AIConfigResolver.getUserAISettings(req.userId, clientAiSettings);
      if (aiSettings) {
        Logger.info('[UserCharacterObs] 自动获取 AI 配置:', aiSettings.model, aiSettings.apiUrl);
      }
    }

    // 3. 六爻推导：有 AI 配置 + 补充描述时调用 AI，否则使用默认值
    if (supplementDescription && aiSettings?.apiUrl && aiSettings?.model) {
      try {
        const aiSixYao = await HexagramDeriver.deriveSixYaoWithAI(
          supplementDescription,
          congenital,
          aiSettings
        );
        if (aiSixYao && aiSixYao.length === 6) {
          congenital.sixYao = aiSixYao;
          derivationMethod = 'test_vector+ai';
          Logger.info('[UserCharacterObs] AI 六爻推导成功');
        }
      } catch (aiErr) {
        Logger.warn('[UserCharacterObs] AI 六爻推导失败，降级为默认值:', aiErr.message);
        // 降级：保留 deriveCongenitalFromVector 生成的默认六爻
      }
    }

    // 3. 观法协议推导
    const observationProtocol = HexagramDeriver.deriveObservationProtocol(congenital);

    ResponseUtil.success(res, {
      congenital,
      observationProtocol,
      derivationMethod
    });
  } catch (error) {
    Logger.error('观法推导失败:', error);
    ResponseUtil.error(res, '观法推导失败: ' + error.message, 500);
  }
});

/**
 * Phase B.3.1 · 后天观法计算
 * POST /api/user-character-observation/calculate-acquired
 *
 * 输入:
 * {
 *   saveId: "存档ID",
 *   userCharacterId: "玩家角色ID",
 *   birthTime: { year: 3421, month: 3, day: 15, hour: 7 },
 *   gender: "male" | "female" | "unknown",
 *   realm: "练气"  // 修为境界，影响大限步长
 * }
 *
 * 输出:
 * {
 *   mingPan: { birthTime, bazi, mingGong, shenGong, daXian, qiYun, daXianConfig },
 *   currentDaXian: { step, startAge, endAge, gan, zhi, hexagram, ... },
 *   currentLiuNian: { gan, zhi, element, nayin },
 *   acquiredObservation: { dimensions, dominantHexagram, trajectory },
 *   yaoHistory: [ ... ]
 * }
 */
router.post('/calculate-acquired', async (req, res) => {
  try {
    const {
      saveId,
      userCharacterId,
      birthTime,
      gender = 'unknown',
      realm = null
    } = req.body;

    Logger.info('[UserCharacterObs] POST /calculate-acquired');

    if (!birthTime || !birthTime.year) {
      return ResponseUtil.error(res, 'birthTime 参数不能为空', 400);
    }

    // 1. 八字排盘
    const mingPan = BaziEngine.deriveMingPan(birthTime, gender, null, realm);
    if (!mingPan) {
      return ResponseUtil.error(res, '八字排盘失败', 500);
    }

    // 2. 获取存档游戏时间 + 后天状态
    let gameTime = null;
    let yaoHistory = [];
    let characterState = null;

    if (saveId && userCharacterId) {
      const save = await UserSave.findById(saveId).lean();
      if (save) {
        gameTime = save.data?.worldState?.gameTime || null;
        characterState = await saveStateService.getCharacterState(saveId, userCharacterId);
        yaoHistory = characterState?.yaoHistory || [];
      }
    }

    // 3. 当前大运 / 流年
    let currentDaXian = null;
    let currentLiuNian = null;

    if (gameTime) {
      currentDaXian = BaziEngine.getCurrentDaXian(mingPan, gameTime);
      currentLiuNian = BaziEngine.getCurrentLiuNian(gameTime.year);
    } else {
      // 无游戏时间时，默认取第一步大运 + 出生年流年
      currentDaXian = mingPan.daXian?.[0] || null;
      currentLiuNian = BaziEngine.getCurrentLiuNian(birthTime.year);
    }

    // 4. 后天观法组装
    // 基于当前大运卦象 + 后天变爻历史，生成 acquiredObservation
    const acquiredObservation = _buildAcquiredObservation(
      currentDaXian,
      currentLiuNian,
      yaoHistory,
      characterState
    );

    ResponseUtil.success(res, {
      mingPan,
      currentDaXian,
      currentLiuNian,
      acquiredObservation,
      yaoHistory
    });
  } catch (error) {
    Logger.error('后天观法计算失败:', error);
    ResponseUtil.error(res, '后天观法计算失败: ' + error.message, 500);
  }
});

/**
 * 获取64卦选项列表（供前端选择器使用）
 * GET /api/user-character-observation/hexagram-options
 */
router.get('/hexagram-options', async (req, res) => {
  try {
    const options = HexagramDeriver.getHexagramOptions();
    ResponseUtil.success(res, { options, total: options.length });
  } catch (error) {
    Logger.error('获取卦象选项失败:', error);
    ResponseUtil.error(res, '获取卦象选项失败', 500);
  }
});

/**
 * 卦象译文查询
 * POST /api/user-character-observation/hexagram/derive-translation
 */
router.post('/hexagram/derive-translation', async (req, res) => {
  try {
    const { hexagramName } = req.body;
    if (!hexagramName) {
      return ResponseUtil.error(res, 'hexagramName 不能为空', 400);
    }

    const translation = HexagramDeriver.deriveTranslation(hexagramName);
    ResponseUtil.success(res, { hexagramName, translation });
  } catch (error) {
    Logger.error('卦象译文查询失败:', error);
    ResponseUtil.error(res, '卦象译文查询失败', 500);
  }
});

// ═══════════════════════════════════════════
// 私有辅助：后天观法组装
// ═══════════════════════════════════════════

/**
 * 基于大运/流年/变爻历史构建 acquiredObservation
 */
function _buildAcquiredObservation(currentDaXian, currentLiuNian, yaoHistory, characterState) {
  // 默认结构
  const result = {
    dimensions: {
      interventionDepth: { value: 0.5, bias: '', swingCount: 0 },
      emotionalExpression: { value: 0.5, bias: '', swingCount: 0 },
      timeOrientation: { value: 0.5, bias: '', swingCount: 0 },
      spaceOrientation: { value: 0.5, bias: '', swingCount: 0 }
    },
    dominantHexagram: '',
    trajectory: []
  };

  // 如果有变爻历史，基于历史计算维度偏移
  if (yaoHistory && yaoHistory.length > 0) {
    // 计算介入深度：变爻次数越多，偏移越大
    const changeCount = yaoHistory.length;
    result.dimensions.interventionDepth.value = Math.min(0.5 + changeCount * 0.05, 1.0);
    result.dimensions.interventionDepth.swingCount = changeCount;

    // 取最后一次变爻的目标卦为后天主导卦
    const lastChange = yaoHistory[yaoHistory.length - 1];
    if (lastChange.toHexagram) {
      result.dominantHexagram = lastChange.toHexagram;
    }

    // 变爻轨迹
    result.trajectory = yaoHistory.map(change => ({
      timestamp: change.timestamp || new Date(),
      fromHexagram: change.fromHexagram || '',
      toHexagram: change.toHexagram || '',
      triggerDimension: change.trigger || '',
      triggerBeadId: change.beadId || ''
    }));
  }

  // 如果当前大运有卦象，作为 bias 参考
  if (currentDaXian?.hexagram) {
    result.dimensions.timeOrientation.bias = currentDaXian.hexagram;
  }

  // 如果当前流年有卦象（通过纳音五行映射），作为 emotional bias
  if (currentLiuNian?.element) {
    const elementToTrigram = { 木: '震', 火: '离', 土: '坤', 金: '乾', 水: '坎' };
    result.dimensions.emotionalExpression.bias = elementToTrigram[currentLiuNian.element] || '';
  }

  return result;
}

/**
 * Phase E · 选择追踪
 * POST /api/user-character-observation/track-decision
 *
 * 输入:
 * {
 *   saveId: "存档ID",
 *   decision: {
 *     type: "interventionDepth",
 *     choice: "intervene",
 *     context: "选择冲上去挡剑（可选）",
 *     beadId: "chnv2_xxx（可选）",
 *     spacetime: { year: 3421, month: 3, day: 16, hour: 2 }（可选）
 *   }
 * }
 *
 * 输出:
 * {
 *   updatedDimension: { type, value, bias, swingCount, previousValue },
 *   newDominantHexagram: "雷水解",
 *   previousDominantHexagram: "火水未济",
 *   shiftNarrative: "...",
 *   generatedBeadId: "chnv2_xxx" | null,
 *   isSignificantShift: true | false,
 *   trajectoryLength: 3
 * }
 */
router.post('/track-decision', async (req, res) => {
  try {
    const { saveId, decision } = req.body;

    Logger.info('[UserCharacterObs] POST /track-decision');

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 不能为空', 400);
    }
    if (!decision || !decision.type || !decision.choice) {
      return ResponseUtil.error(res, 'decision 必须包含 type 和 choice', 400);
    }

    const validTypes = ['interventionDepth', 'emotionalExpression', 'timeOrientation', 'spaceOrientation'];
    if (!validTypes.includes(decision.type)) {
      return ResponseUtil.error(res, `无效的决策类型: ${decision.type}`, 400);
    }

    const result = await AcquiredObservationTracker.trackDecision(decision, saveId);

    ResponseUtil.success(res, result);
  } catch (error) {
    Logger.error('选择追踪失败:', error);
    ResponseUtil.error(res, '选择追踪失败: ' + error.message, 500);
  }
});

/**
 * Phase E · 获取当前后天观法状态
 * GET /api/user-character-observation/acquired-state?saveId=xxx
 */
router.get('/acquired-state', async (req, res) => {
  try {
    const { saveId } = req.query;

    Logger.info('[UserCharacterObs] GET /acquired-state');

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 不能为空', 400);
    }

    const state = await AcquiredObservationTracker.getCurrentState(saveId);

    ResponseUtil.success(res, { acquiredObservation: state });
  } catch (error) {
    Logger.error('获取后天观法状态失败:', error);
    ResponseUtil.error(res, '获取后天观法状态失败: ' + error.message, 500);
  }
});

/**
 * Phase F · 观法凝练书
 * GET /api/user-character-observation/condensation?saveId=xxx
 *
 * 输出:
 * {
 *   congenitalObservation: { name, symbol, narrative },
 *   acquiredEvolution: { startHexagram, endHexagram, shiftNarrative, dimensionTrajectory, totalShifts },
 *   currentDimensions: { ... },
 *   keyMoments: [ ... ],
 *   npcImpressions: [ ... ],
 *   statistics: { totalBeads, totalDecisions, totalShifts, playTime, trajectoryLength },
 *   _meta: { generatedAt, saveId, gameId, version }
 * }
 */
router.get('/condensation', async (req, res) => {
  try {
    const { saveId } = req.query;

    Logger.info('[UserCharacterObs] GET /condensation');

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 不能为空', 400);
    }

    const condensation = await ObservationCondensationService.generate(saveId);

    ResponseUtil.success(res, condensation);
  } catch (error) {
    Logger.error('观法凝练书生成失败:', error);
    ResponseUtil.error(res, '观法凝练书生成失败: ' + error.message, 500);
  }
});

module.exports = router;
