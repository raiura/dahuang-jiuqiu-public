const express = require('express');
const router = express.Router({ mergeParams: true });
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');
const { optionalAuth } = require('../middleware/auth');
const { validateBody } = require('../middleware/validator');
const { chronicleSchemas } = require('../validators');

/**
 * Chronicle 编年史查询路由
 *
 * SETTINGS-P2-2026-0722：V1 废弃端点（/scene、/player、/all、POST /、/weight、/threads、/relations、/world-events）
 * 已随 Phase 2 后端拆除一并移除，仅保留 /saves 与 /v2/* 端点。
 *
 * 路由前缀: /api/games/:gameId/chronicle
 */

/**
 * GET /api/games/:gameId/chronicle/saves
 * 获取游戏的所有存档列表（编辑器用，不需要用户认证）
 * Query: 无
 */
router.get('/saves', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;

    const { UserSave } = require('../models');

    const saves = await UserSave.find({ gameId })
      .select('_id name description gameId isPinned isAutoSave stats createdAt updatedAt data.playerName')
      .sort({ updatedAt: -1 })
      .lean();

    const simplifiedSaves = saves.map(save => ({
      _id: save._id,
      name: save.name || '存档 ' + save._id.toString().substring(0, 8),
      description: save.description,
      gameId: save.gameId,
      isPinned: save.isPinned,
      isAutoSave: save.isAutoSave,
      stats: save.stats,
      createdAt: save.createdAt,
      updatedAt: save.updatedAt,
      data: {
        playerName: save.data?.playerName || null
      }
    }));

    ResponseUtil.success(res, simplifiedSaves);
  } catch (error) {
    Logger.error('[Chronicle] 获取存档列表失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

// ═══ Chronicle V2.0 端点 ═══

const ChronicleQueryEngineV2 = require('../services/chronicleQueryEngineV2');
const PromptAssembler = require('../services/promptAssembler');

/**
 * GET /api/games/:gameId/chronicle-v2/timeline
 * 皇极经世书时间线查询
 * Query: saveId (必填), layer, ownerType, ownerId, sort, limit
 */
router.get('/v2/timeline', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, layer, ownerType, ownerId, sort = 'time-desc', limit = 20 } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    let timeRange = null;
    if (req.query.year) {
      timeRange = { year: parseInt(req.query.year) };
      if (req.query.month) timeRange.month = parseInt(req.query.month);
      if (req.query.day) timeRange.day = parseInt(req.query.day);
    }

    const result = await ChronicleQueryEngineV2.queryTimeline({
      gameId,
      saveId,
      layer: layer ? parseInt(layer) : null,
      ownerType,
      ownerId,
      timeRange,
      sort,
      limit: parseInt(limit)
    });

    ResponseUtil.success(res, result);
  } catch (error) {
    Logger.error('[Chronicle V2] timeline 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/context
 * 六维上下文查询（核心）
 * Query: saveId, sceneId, characterId, currentYear, currentMonth, currentDay, currentHour
 */
router.get('/v2/context', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const {
      saveId,
      sceneId,
      characterId,
      currentYear,
      currentMonth,
      currentDay,
      currentHour
    } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    if (!currentYear || !currentMonth || !currentDay || !currentHour) {
      return ResponseUtil.error(res, 'currentYear, currentMonth, currentDay, currentHour 为必填参数', 400);
    }

    const currentTime = {
      year: parseInt(currentYear),
      month: parseInt(currentMonth),
      day: parseInt(currentDay),
      hour: parseInt(currentHour)
    };

    const context = await ChronicleQueryEngineV2.queryContext({
      gameId,
      saveId,
      sceneId,
      characterId,
      currentTime
    });

    ResponseUtil.success(res, context);
  } catch (error) {
    Logger.error('[Chronicle V2] context 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/perspective
 * 多视角 Prompt 预览
 * Query: saveId, sceneId, characterId, npcName, sceneName, perspective, totalBudget
 */
router.get('/v2/perspective', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const {
      saveId,
      sceneId,
      characterId,
      npcName,
      sceneName,
      perspective = 'all',
      currentYear,
      currentMonth,
      currentDay,
      currentHour,
      totalBudget = 380
    } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    let currentTime = null;
    if (currentYear && currentMonth && currentDay && currentHour) {
      currentTime = {
        year: parseInt(currentYear),
        month: parseInt(currentMonth),
        day: parseInt(currentDay),
        hour: parseInt(currentHour)
      };
    } else {
      const { UserSave } = require('../models');
      const save = await UserSave.findById(saveId).lean();
      currentTime = save?.data?.worldState?.gameTime || { year: 1, month: 1, day: 1, hour: 0 };
    }

    const context = await ChronicleQueryEngineV2.queryContext({
      gameId,
      saveId,
      sceneId,
      characterId,
      currentTime
    });

    if (perspective !== 'all') {
      const singlePrompt = PromptAssembler.assembleSinglePerspective(perspective, context, {
        npcName,
        sceneName
      });
      ResponseUtil.success(res, {
        promptText: singlePrompt,
        tokenCount: PromptAssembler._estimateTokens(singlePrompt),
        perspective
      });
      return;
    }

    const assembled = await PromptAssembler.assemble(context, {
      npcName,
      sceneName,
      totalBudget: parseInt(totalBudget),
      sceneType: context?.scene?.type || 'DEFAULT'
    });

    ResponseUtil.success(res, assembled);
  } catch (error) {
    Logger.error('[Chronicle V2] perspective 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/hooks
 * 悬钩查询
 * Query: saveId, characterId, status, urgency, limit
 */
router.get('/v2/hooks', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, characterId, status = 'active', urgency, limit = 10 } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    const result = await ChronicleQueryEngineV2.queryHooks({
      gameId,
      saveId,
      characterId,
      status,
      urgency,
      limit: parseInt(limit)
    });

    ResponseUtil.success(res, result);
  } catch (error) {
    Logger.error('[Chronicle V2] hooks 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/core-moments
 * 高光时刻查询
 * Query: saveId, characterId, minImpact, limit
 */
router.get('/v2/core-moments', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, characterId, minImpact = 0.8, limit = 10 } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    const result = await ChronicleQueryEngineV2.queryCoreMoments({
      gameId,
      saveId,
      characterId,
      minImpact: parseFloat(minImpact),
      limit: parseInt(limit)
    });

    ResponseUtil.success(res, result);
  } catch (error) {
    Logger.error('[Chronicle V2] core-moments 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/layers
 * 按皇极层级查询
 * Query: saveId, layer (必填 1-4), year, month, day, limit
 */
router.get('/v2/layers', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, layer, year, month, day, limit = 20 } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    if (!layer) {
      return ResponseUtil.error(res, 'layer 为必填参数', 400);
    }

    const layerNum = parseInt(layer);
    if (layerNum < 1 || layerNum > 4) {
      return ResponseUtil.error(res, 'layer 必须是 1-4 之间的数字', 400);
    }

    let timeRange = null;
    if (year) {
      timeRange = { year: parseInt(year) };
      if (month) timeRange.month = parseInt(month);
      if (day) timeRange.day = parseInt(day);
    }

    const result = await ChronicleQueryEngineV2.queryByLayer({
      gameId,
      saveId,
      layer: layerNum,
      timeRange,
      limit: parseInt(limit)
    });

    ResponseUtil.success(res, result);
  } catch (error) {
    Logger.error('[Chronicle V2] layers 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/stats
 * Chronicle V2.0 统计数据（用于设置面板）
 * Query: saveId
 */
router.get('/v2/stats', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    const stats = await ChronicleQueryEngineV2.getStats(gameId, saveId);

    ResponseUtil.success(res, stats);
  } catch (error) {
    Logger.error('[Chronicle V2] stats 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/beads
 * ChronicleV2 珠子查询（观测台珠串主查询端点——TD-OBS-P3 注释修正，原「Phase 3 测试用」陈旧）
 * Query: saveId(必填), eventType, beadType, ownerType, ownerId, characterId, sceneId, limit, layer
 * v1.0 新增天象过滤: hexagram, element, weatherCode, branch, resonanceLevel
 * v1.1 新增珠子类型过滤: beadType (scene/movement/reflection/celestial/consolidated/object/world/item)
 * TD-OBS-P0-2 新增: layer 层级过滤（1|2|3|4 或逗号列表）
 * TD-OBS-P3: limit 上限 1000（防无界查询）+ total 返回真实匹配数（原为截断后数）
 */
router.get('/v2/beads', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const {
      saveId, eventType, beadType, ownerType, ownerId, characterId, sceneId, limit = 20, layer,
      // v1.0 天象过滤参数
      hexagram, element, weatherCode, branch, resonanceLevel,
      // 2026-09-08 观测台历史链：按 entryIds 拉珠(逗号分隔·可选·不影响既有查询)
      entryIds
    } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    const { ChronicleV2 } = require('../models');
    const query = { gameId, saveId };

    if (eventType) query.eventType = eventType;
    if (beadType) query.beadType = beadType;
    if (ownerType) query.ownerType = ownerType;
    if (ownerId) query.ownerId = ownerId;
    if (sceneId) query['spacetime.sceneId'] = sceneId;
    if (characterId) {
      // characterId 同时匹配角色锚、对话观测者和群像参与者，
      // 确保能查到角色自己的经历珠子以及涉及该角色的群像对话珠子
      query.$or = [
        { 'characterAnchor.characterId': characterId },
        { 'encounter.observerId': characterId },
        { participants: characterId }
      ];
    }

    // 2026-09-08 观测台历史链：按 entryIds 拉珠(逗号分隔·可选·history-chain 变爻节点关联珠子用)
    if (entryIds) {
      const ids = String(entryIds).split(',').map(s => s.trim()).filter(Boolean);
      if (ids.length) query.entryId = { $in: ids };
    }

    // TD-OBS-P0-2：layer 层级过滤（1|2|3|4 或逗号列表，辰/日/月/年）——
    // 观测台珠串按层级筛选；无 layer 参数时零回归（行为与现状完全一致）
    if (layer) {
      const layers = String(layer).split(',').map(n => parseInt(n, 10)).filter(n => !Number.isNaN(n));
      if (layers.length) query.layer = { $in: layers };
    }

    // v1.0 新增：天象过滤条件
    if (hexagram) query['celestial.composite.hexagram'] = hexagram;
    if (element) query['celestial.composite.element'] = element;
    if (weatherCode) query['celestial.layers.day.weatherCode'] = weatherCode;
    if (branch) query['celestial.layers.hour.branch'] = branch;
    if (resonanceLevel) query['celestial.resonance.level'] = resonanceLevel;

    // TD-OBS-P3：limit 上限 1000（契约暗卫 LOW-2——原 parseInt 无 max 保护，超限静默截断无感知）
    const limitN = Math.min(parseInt(limit) || 20, 1000);
    const beads = await ChronicleV2.find(query)
      .sort({ createdAt: -1 })
      .limit(limitN)
      .lean();
    // TD-OBS-P3：total 返回真实匹配数（原为截断后 beads.length——limit 截断时失真）
    const total = await ChronicleV2.countDocuments(query);

    // 2026-09-08 观测台珠子分类：补 targetCharNames（查 Character·"与谁相关"可读名·非ID）——珠子流/历史链按类显示用
    try {
      const allIds = [...new Set((beads || []).flatMap(b => Array.isArray(b.targetCharIds) ? b.targetCharIds : []))];
      if (allIds.length) {
        const chars = await models.Character.find({ _id: { $in: allIds } }).select('_id name').lean();
        const nameMap = new Map(chars.map(c => [String(c._id), c.name || '']));
        beads.forEach(b => { b.targetCharNames = (Array.isArray(b.targetCharIds) ? b.targetCharIds : []).map(String).map(id => nameMap.get(id) || id); });
      }
    } catch (_) { /* 名字补查失败降级（不影响主链路） */ }

    ResponseUtil.success(res, { total, beads });
  } catch (error) {
    Logger.error('[Chronicle V2] beads 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle/v2/recall-window
 * 观测台召回链路视图（TD-OBS-P0-1，2026-08-14 雷放行）
 * Query: saveId(必填), characterId(必填), sceneId(可选), now(可选, 游戏内时间 JSON 字符串)
 * 返回：recallByTimeWindow 的窗口召回结果（selfBeads 条目含她的月/年视角 viewpoint）
 * 只读 + silent：不写 recall-window.log（证据日志仅记录生产召回，E-2/E-3 标定锚点不被污染）
 */
router.get('/v2/recall-window', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, characterId, sceneId = '', now } = req.query;

    if (!saveId || !characterId) {
      return ResponseUtil.error(res, 'saveId 与 characterId 为必填参数', 400);
    }

    let parsedNow = null;
    if (now) {
      try {
        parsedNow = JSON.parse(now);
      } catch (e) {
        return ResponseUtil.error(res, 'now 参数需为 JSON 字符串', 400);
      }
    }

    const { recallByTimeWindow } = require('../services/recallByTimeWindow');
    const result = await recallByTimeWindow({
      gameId, saveId, characterId, sceneId,
      now: parsedNow,
      options: { silent: true } // 观测台查询不写证据日志（TD-OBS-P0-1，边界/消费暗卫要求）
    });

    ResponseUtil.success(res, result);
  } catch (error) {
    Logger.error('[Chronicle V2] recall-window 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle/v2/prompt-audit-history
 * 哨点审计历史（TD-OBS-P2 修正，2026-08-15 用户实测：主窗口对话的哨点前端不可见——
 * 数据在 prompt-audit.log（JSONL，每次审计持久化）但无查询入口，消费断层）
 * Query: saveId(必填), limit(可选, 默认 10, 上限 50)
 * 返回：按 saveId 过滤、时间倒序的最近 N 条哨点审计报告（结构与 debug.promptAudit 一致）
 * 只读：仅读 backend/logs/prompt-audit.log 文件，不落库、不触发审计
 */
router.get('/v2/prompt-audit-history', optionalAuth, async (req, res) => {
  try {
    const { saveId, limit = 10 } = req.query;
    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }
    const fs = require('fs');
    const path = require('path');
    const auditLog = path.join(__dirname, '..', 'logs', 'prompt-audit.log');
    if (!fs.existsSync(auditLog)) {
      return ResponseUtil.success(res, { total: 0, reports: [] });
    }
    const maxN = Math.min(parseInt(limit) || 10, 50);
    const lines = fs.readFileSync(auditLog, 'utf8').split('\n').filter(Boolean);
    const reports = [];
    for (let i = lines.length - 1; i >= 0 && reports.length < maxN; i--) {
      try {
        const r = JSON.parse(lines[i]);
        if (r && r.saveId === saveId) reports.push(r);
      } catch (e) { /* 跳过坏行（日志追加中断的残行） */ }
    }
    ResponseUtil.success(res, { total: reports.length, reports });
  } catch (error) {
    Logger.error('[Chronicle V2] prompt-audit-history 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle/v2/subjective-beads
 * 千目凝珠 Phase 0（TD-P1）：角色主观感应珠子查询
 * Query: saveId(必填), characterId(必填), limit(默认20)
 * 返回：指定角色的主观珠子（eventType='subjective_sensing'），含 subjective.reasoning + subjective.resonance
 *
 * MASTER-20260915-CHARCHRONICLE 批二（独白封珠闸·雷定音「封珠后才可见」）：
 *   独白珠是**每息**异步生成、同辰续命 append 的（SubjectiveSensingService F3 定音）——不是封珠产物。
 *   故「封珠后可见」落在**读侧过滤**：当前存档若存在未封对话珠，则开珠时空（spacetime 四字段）的
 *   独白一律不下发（＝进行中的心思不给玩家看；least privilege：不该给的数据根本不发到浏览器）。
 *
 *   ★判据钉：用 `spacetime` 四字段，**禁用 createdAt**——同辰续命珠的 createdAt 为首息时刻，
 *     用它会误放行进行中的独白；对话期间时间冻结（QMZ-008）⇒ 进行中独白与开珠**同辰**，等值排除即够。
 *   ★fail-closed：闸门查询异常 / 开珠缺 spacetime ⇒ 返回空 + warn（宁缺勿泄），不放行。
 *   ★消费方实证（2026-09-15 全仓 grep）：本端点此前**前端零调用**（MASTER-20260814-OBS §68），
 *     角色志是它的第一个消费者 ⇒ 闸门无条件生效，无需 gate 参数；将来若出现上帝视角消费方再加旁路。
 */
router.get('/v2/subjective-beads', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, characterId, limit = 20 } = req.query;

    if (!saveId || !characterId) {
      return ResponseUtil.error(res, 'saveId 与 characterId 为必填参数', 400);
    }

    const { ChronicleV2 } = require('../models');

    // ── 独白封珠闸 ──
    let gateNor = null;      // $nor 条件：排除「开珠时空」的独白
    let openSpacetime = null;
    let gateBlocked = false; // fail-closed 短路
    try {
      const DialogueBeadService = require('../services/dialogueBeadService');
      const { sharedBead } = await DialogueBeadService.findOpenDialogueBeads(gameId, saveId);
      if (sharedBead) {
        const sp = sharedBead.spacetime;
        if (sp && sp.year != null && sp.month != null && sp.day != null && sp.hour != null) {
          openSpacetime = sp;
          gateNor = [{
            'spacetime.year': sp.year,
            'spacetime.month': sp.month,
            'spacetime.day': sp.day,
            'spacetime.hour': sp.hour
          }];
        } else {
          // 有开珠但缺时空 → 无法判定 cutoff ⇒ 宁缺勿泄
          gateBlocked = true;
        }
      }
    } catch (gateErr) {
      gateBlocked = true;
      Logger.warn('[Chronicle V2] 独白封珠闸查询失败（fail-closed 返回空）:', gateErr.message);
    }

    if (gateBlocked) {
      try {
        const { probe } = require('../utils/probeLogger');
        probe('独白-封珠闸', `saveId=${saveId} 角色=${characterId} 判定=拦截(fail-closed) 开珠时空=未知`);
      } catch (_) { /* 埋点静默 */ }
      return ResponseUtil.success(res, { total: 0, beads: [], gated: true });
    }

    const query = {
      gameId, saveId,
      ownerType: 'character',
      ownerId: characterId,
      eventType: 'subjective_sensing'
    };
    if (gateNor) query.$nor = gateNor;

    const beads = await ChronicleV2.find(query)
      .sort({ createdAt: -1 })
      .limit(Math.min(parseInt(limit) || 20, 100))
      .lean();

    // 内存兜底：闸门只放行「早于开珠」的独白——异常时空（晚于开珠）一律剔除（防线，不依赖 DB 条件）
    let visible = beads;
    if (openSpacetime) {
      const rank = (sp) => [sp?.year, sp?.month, sp?.day, sp?.hour].map(v => (v == null ? -1 : v));
      const cmp = (a, b) => {
        const ra = rank(a), rb = rank(b);
        for (let i = 0; i < 4; i++) { if (ra[i] !== rb[i]) return ra[i] - rb[i]; }
        return 0;
      };
      visible = beads.filter(b => cmp(b.spacetime || {}, openSpacetime) <= 0);
    }

    try {
      const { probe } = require('../utils/probeLogger');
      probe('独白-封珠闸', `saveId=${saveId} 角色=${characterId} 判定=${gateNor ? '放行' : '无开珠(全放行)'} 命中=${visible.length} 拦截=${beads.length - visible.length} 开珠时空=${openSpacetime ? `${openSpacetime.year}/${openSpacetime.month}/${openSpacetime.day}/${openSpacetime.hour}` : '-'}`);
    } catch (_) { /* 埋点静默 */ }

    ResponseUtil.success(res, { total: visible.length, beads: visible });
  } catch (error) {
    Logger.error('[Chronicle V2] subjective-beads 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle/v2/drill-down
 * 千目凝珠 P6（TD-P6B）：冷层下钻召回——按 beadId 取出 flesh.rawText 完整原始文本
 * Query: saveId(必填), beadId(必填), batch(可选, true=按凝练珠子 condensedFrom 批量召回源辰珠)
 * 不限 layerStatus——冷热层珠子均可召回
 */
router.get('/v2/drill-down', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, beadId, batch } = req.query;

    if (!saveId || !beadId) {
      return ResponseUtil.error(res, 'saveId 和 beadId 为必填参数', 400);
    }

    if (batch === 'true') {
      // 批量模式：查凝练珠子 → 召回所有源辰珠
      const { ChronicleV2 } = require('../models');
      const mongoose = require('mongoose');
      // beadId 兼容 entryId 与 ObjectId（仅合法 ObjectId 才查 _id，避免 CastError）
      const idConditions = [{ entryId: beadId }];
      if (mongoose.Types.ObjectId.isValid(beadId)) {
        idConditions.push({ _id: beadId });
      }
      const condensed = await ChronicleV2.findOne({
        gameId, saveId,
        $or: idConditions
      }).select('entryId condensedFrom').lean();

      if (!condensed) {
        return ResponseUtil.error(res, '未找到指定珠子', 404);
      }

      const sourceBeads = await ChronicleQueryEngineV2.queryDrillDownBatch({
        gameId, saveId, condensedBead: condensed
      });

      return ResponseUtil.success(res, {
        beadId,
        condensedFrom: condensed.condensedFrom || [],
        sourceBeads,
        count: sourceBeads.length
      });
    }

    // 单珠模式
    const result = await ChronicleQueryEngineV2.queryDrillDown({
      gameId, saveId, beadId
    });

    if (!result) {
      return ResponseUtil.error(res, '未找到指定珠子', 404);
    }

    return ResponseUtil.success(res, result);
  } catch (error) {
    Logger.error('[Chronicle V2] drill-down 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/resonance
 * 象数共振召回（观测台用）
 * Query: saveId(必填), beadId(必填), limit(默认5)
 */
router.get('/v2/resonance', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, beadId, limit = 5 } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }
    if (!beadId) {
      return ResponseUtil.error(res, 'beadId 为必填参数', 400);
    }

    const { ChronicleV2 } = require('../models');
    const mongoose = require('mongoose');

    // 查询当前珠子作为 queryBead
    let queryBead;
    try {
      queryBead = await ChronicleV2.findById(beadId).lean();
    } catch (e) {
      return ResponseUtil.error(res, 'beadId 格式错误', 400);
    }

    if (!queryBead) {
      return ResponseUtil.error(res, '未找到指定珠子', 404);
    }
    if (!queryBead.yaoProfile?.hexagram) {
      return ResponseUtil.error(res, '该珠子无卦象信息，无法共振召回', 400);
    }

    // 调用象数共振引擎（排除当前珠子自身）
    const resonanceResult = await ChronicleQueryEngineV2.xiangResonance({
      gameId,
      saveId,
      queryBead,
      options: {
        maxResults: Math.min(Math.max(1, parseInt(limit) || 5), 20),
        minScore: 0.3,
        layers: ['sameHexagram', 'generating', 'yaoPosition', 'complementary'],
        timeDecay: true,
        excludeBeadId: beadId
      }
    });

    if (!resonanceResult?.beads || resonanceResult.beads.length === 0) {
      return ResponseUtil.success(res, {
        beadId,
        beads: [],
        resonanceScores: [],
        queryMeta: resonanceResult?.queryMeta || { totalScanned: 0, averageScore: 0, dominantLayer: null }
      });
    }

    // 二次查询补全珠子详情
    const beadIds = resonanceResult.beads.map(id => {
      try { return mongoose.Types.ObjectId(id); } catch (e) { return id; }
    });
    const beadDocs = await ChronicleV2.find({ _id: { $in: beadIds } })
      .select('summary spacetime createdAt yaoProfile beadType eventType')
      .lean();

    // 按共振结果顺序排列
    const docMap = new Map();
    for (const doc of beadDocs) {
      const idStr = doc._id?.toString?.() || doc._id;
      docMap.set(idStr, doc);
    }

    const beads = resonanceResult.beads
      .map(id => docMap.get(id))
      .filter(Boolean);

    ResponseUtil.success(res, {
      beadId,
      beads,
      resonanceScores: resonanceResult.resonanceScores,
      queryMeta: resonanceResult.queryMeta
    });
  } catch (error) {
    Logger.error('[Chronicle V2] resonance 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/experience-context
 * 三层漏斗检索测试（Phase 3）
 * Query: saveId(必填), characterId(必填), sceneId, playerInput
 */
router.get('/v2/experience-context', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, characterId, sceneId, playerInput } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }
    if (!characterId) {
      return ResponseUtil.error(res, 'characterId 为必填参数', 400);
    }

    // 获取场景上下文
    let sceneContext = {};
    let scene = null;
    if (sceneId) {
      const { Scene } = require('../models');
      scene = await Scene.findOne({ gameId, sceneId }).lean();
      if (scene) {
        sceneContext = {
          sceneId: scene.sceneId,
          sceneName: scene.sceneName,
          description: scene.description,
          atmosphere: scene.hourlyAtmosphere?.default || '',
          historicalAura: scene.historicalAura,
          hour: 0
        };
      }
    }

    const ExperienceContextBuilder = require('../services/experienceContextBuilder');

    // v3.0 构造场景卦象侧写（简化版，供 xiangResonance 使用）
    let sceneYaoProfile = null;
    if (sceneContext.sceneId && scene) {
      const nayiaEng = require('../services/nayiaEngine');
      let element = '';
      try {
        const hexResult = nayiaEng.deriveHexagram(scene.hexagram?.name);
        if (hexResult) element = hexResult.element || '';
      } catch (e) { /* 静默降级 */ }
      sceneYaoProfile = {
        sceneId: scene.sceneId,
        hexagram: scene.hexagram?.name || '',
        symbol: scene.hexagram?.symbol || '',
        auraSignature: { element }
      };
    }

    const result = await ExperienceContextBuilder.build(
      characterId, sceneContext, playerInput || null, req.userId,
      gameId, saveId, sceneYaoProfile
    );

    ResponseUtil.success(res, {
      characterId,
      sceneId: sceneContext.sceneId || null,
      playerInput: playerInput || null,
      sources: {
        exactCount: result.sources.exact.length,
        auraCount: result.sources.aura.length,
        fallbackCount: result.sources.fallback.length,
        xiangCount: result.sources.xiang.length,
        finalCount: result.sources.final.length
      },
      experiences: result.experiences
    });
  } catch (error) {
    Logger.error('[Chronicle V2] experience-context 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

// ═══════════════════════════════════════════════════════════
// Task-SCENE-02 新增：场景珠子召回层 API
// ═══════════════════════════════════════════════════════════

/**
 * GET /api/games/:gameId/chronicle-v2/timeline/scene
 * 场景时间线查询（聚合子场景 L1 珠子）
 * Query: saveId(必填), sceneId(必填), limit
 */
router.get('/v2/timeline/scene', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, sceneId, limit = 15 } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }
    if (!sceneId) {
      return ResponseUtil.error(res, 'sceneId 为必填参数', 400);
    }

    const { UserSave } = require('../models');
    const save = await UserSave.findById(saveId).lean();
    const currentTime = save?.data?.worldState?.gameTime || { year: 1, month: 1, day: 1, hour: 0 };

    const entries = await ChronicleQueryEngineV2.queryImmediateWithChildren({
      gameId,
      saveId,
      sceneId,
      currentTime,
      limit: parseInt(limit)
    });

    ResponseUtil.success(res, {
      gameId,
      saveId,
      sceneId,
      limit: parseInt(limit),
      total: entries.length,
      timeline: entries
    });
  } catch (error) {
    Logger.error('[Chronicle V2] timeline/scene 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/context/scene
 * 场景六维上下文查询
 * Query: saveId(必填), sceneId(必填), currentYear, currentMonth, currentDay, currentHour
 */
router.get('/v2/context/scene', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const {
      saveId,
      sceneId,
      currentYear,
      currentMonth,
      currentDay,
      currentHour
    } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }
    if (!sceneId) {
      return ResponseUtil.error(res, 'sceneId 为必填参数', 400);
    }

    let currentTime;
    if (currentYear && currentMonth && currentDay && currentHour) {
      currentTime = {
        year: parseInt(currentYear),
        month: parseInt(currentMonth),
        day: parseInt(currentDay),
        hour: parseInt(currentHour)
      };
    } else {
      const { UserSave } = require('../models');
      const save = await UserSave.findById(saveId).lean();
      currentTime = save?.data?.worldState?.gameTime || { year: 1, month: 1, day: 1, hour: 0 };
    }

    const context = await ChronicleQueryEngineV2.querySceneContext({
      gameId,
      saveId,
      sceneId,
      currentTime
    });

    ResponseUtil.success(res, context);
  } catch (error) {
    Logger.error('[Chronicle V2] context/scene 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/experiences/scene
 * 场景经历三层漏斗检索
 * Query: saveId(必填), sceneId(必填), playerInput
 */
router.get('/v2/experiences/scene', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, sceneId, playerInput } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }
    if (!sceneId) {
      return ResponseUtil.error(res, 'sceneId 为必填参数', 400);
    }

    // 获取场景上下文
    let sceneContext = {};
    let scene = null;
    const { Scene } = require('../models');
    scene = await Scene.findOne({ gameId, sceneId }).lean();
    if (scene) {
      sceneContext = {
        sceneId: scene.sceneId,
        sceneName: scene.sceneName,
        description: scene.description,
        atmosphere: scene.hourlyAtmosphere?.default || '',
        historicalAura: scene.historicalAura,
        hour: 0
      };
    }

    const ExperienceContextBuilder = require('../services/experienceContextBuilder');

    // 构造场景卦象侧写
    let sceneYaoProfile = null;
    if (scene) {
      const nayiaEng = require('../services/nayiaEngine');
      let element = '';
      try {
        const hexResult = nayiaEng.deriveHexagram(scene.hexagram?.name);
        if (hexResult) element = hexResult.element || '';
      } catch (e) { /* 静默降级 */ }
      sceneYaoProfile = {
        sceneId: scene.sceneId,
        hexagram: scene.hexagram?.name || '',
        symbol: scene.hexagram?.symbol || '',
        auraSignature: { element }
      };
      sceneContext.sceneYaoProfile = sceneYaoProfile;
    }

    const result = await ExperienceContextBuilder.buildForScene(
      sceneId, sceneContext, playerInput || null, req.userId,
      gameId, saveId
    );

    ResponseUtil.success(res, {
      sceneId,
      playerInput: playerInput || null,
      sources: {
        exactCount: result.sources.exact.length,
        auraCount: result.sources.aura.length,
        fallbackCount: result.sources.fallback.length,
        xiangCount: result.sources.xiang.length,
        finalCount: result.sources.final.length
      },
      experiences: result.experiences
    });
  } catch (error) {
    Logger.error('[Chronicle V2] experiences/scene 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/chronicles/experiences
 * 查询 ChronicleV2 中的 experience 类型珠子（Phase 4: 经历编辑器数据源）
 */
router.get('/experiences', optionalAuth, async (req, res) => {
  try {
    const gameId = req.params.gameId;
    const { saveId, characterId } = req.query;

    if (!gameId || !saveId) {
      return ResponseUtil.error(res, 'gameId 和 saveId 为必填参数', 400);
    }

    const { ChronicleV2 } = require('../models');

    const query = {
      gameId,
      saveId,
      eventType: 'experience'
    };

    if (characterId) {
      query['characterAnchor.characterId'] = characterId;
    }

    const entries = await ChronicleV2.find(query)
      .sort({
        'spacetime.year': -1,
        'spacetime.month': -1,
        'spacetime.day': -1,
        'spacetime.hour': -1
      })
      .limit(100)
      .lean();

    Logger.info(`[Chronicle V2] experiences 查询: gameId=${gameId}, saveId=${saveId}, characterId=${characterId || 'all'}, results=${entries.length}`);

    ResponseUtil.success(res, {
      gameId,
      saveId,
      characterId: characterId || null,
      total: entries.length,
      experiences: entries
    });
  } catch (error) {
    Logger.error('[Chronicle V2] experiences 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle/experiences/panel
 * TD-YAOCHAIN-P3 ★2A（2026-08-22，MASTER-YAOCHAIN ★2 雷定音 A 双轨治理）：
 * 游戏内角色面板专用经历珠端点——面板改读后端珠（封珠即凝·世界观一致），
 * localStorage 旧链降级为前端 fallback（勿硬删，防离线断裂）。
 * 字段形状对齐观测台实证结构（`acquiredHex` 实证渲染块·js/observatory/beads-yao.js 原 :540）：
 *   changedYao 数组 / acquiredHexagram / houtian。
 * 与 /experiences（Phase 4 经历编辑器原始数据源）并存——本端点做面板形状投影，
 * 不动编辑器契约。生产针「经历-面板消费」= 消费侧实测锚（guanwai-probes.log）。
 */
router.get('/experiences/panel', optionalAuth, async (req, res) => {
  try {
    const gameId = req.params.gameId;
    const { saveId, characterId } = req.query;

    if (!gameId || !saveId || !characterId) {
      return ResponseUtil.error(res, 'gameId/saveId/characterId 为必填参数', 400);
    }

    // MASTER-20260915-CHARCHRONICLE 批二（CC-5）：limit 参数化——默认 10（旧调用行为逐字不变），上限 50。
    // 消费差异：面板概要链只要计数（默认 10 够）；角色志弹窗经历页签要深读列表（30 条）。
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 50);

    const { ChronicleV2 } = require('../models');
    const SaveStateService = require('../services/saveStateService');
    const ownerResolver = require('../services/ownerResolver');
    const { recallRealmExperience } = require('../services/recallByTimeWindow');

    const playerOwner = await ownerResolver.resolvePlayerOwnerForSave({ saveId });
    const isPlayerPanel = playerOwner?.ownerType === 'playerCharacter'
      && String(playerOwner.ownerId) === String(characterId);
    const [entries, realmRows] = await Promise.all([
      ChronicleV2.find({
        gameId,
        saveId,
        eventType: 'experience',
        'characterAnchor.characterId': characterId
      })
        .sort({
          'spacetime.year': -1,
          'spacetime.month': -1,
          'spacetime.day': -1,
          'spacetime.hour': -1
        })
        .limit(limit)
        .lean(),
      // 显式玩家读口才接 realm；NPC 面板保持原 eventType=experience 查询，不默认泄给 NPC。
      isPlayerPanel
        ? recallRealmExperience({ gameId, saveId, ownerId: playerOwner.ownerId, limit })
        : Promise.resolve([])
    ]);

    // 存档级形相层 + 变爻史（消费面统一读入口；旧档懒补偿自愈由 getCharacterState 承担）
    const state = await SaveStateService.getCharacterState(saveId, characterId);
    // beadId → 变爻实值（from→to / changedYao）——经历珠与 yaoHistory 的缝合线
    const yaoByBeadId = {};
    for (const h of (state?.yaoHistory || [])) {
      if (h?.beadId) yaoByBeadId[h.beadId] = h;
    }

    const experiences = entries.map(bead => {
      const yc = yaoByBeadId[bead.entryId] || null;
      const st = bead.spacetime || {};
      return {
        id: bead.entryId,
        summary: bead.summary || bead.yaoChange?.condensedText || '',
        gameDate: bead.gameDate || (st.year + '年' + st.month + '月' + st.day + '日'),
        spacetime: st,
        yaoPosition: bead.yaoAnchor?.position ?? null,
        yaoName: bead.yaoAnchor?.name || '',
        fromHexagram: yc?.fromHexagram || null,
        toHexagram: yc?.toHexagram || null,
        changedYao: Array.isArray(yc?.changedYao) ? yc.changedYao
          : (bead.yaoAnchor?.position != null ? [bead.yaoAnchor.position] : []),
        impactScore: bead.experienceMeta?.impactScore ?? 0,
        isCoreMoment: bead.experienceMeta?.isCoreMoment === true,
        updateCount: bead.versionHistory?.updateCount || 1,
        // 2026-09-08 珠子分类显示：补 eventType(分类标识) + targetCharIds(与谁相关·ID) + targetCharNames(下方补查可读名)
        eventType: bead.eventType || '',
        targetCharIds: Array.isArray(bead.targetCharIds) ? bead.targetCharIds : [],
        targetCharNames: [],
        source: 'backend-bead'
      };
    });

    for (const row of realmRows) {
      const st = row.spacetime || {};
      experiences.push({
        id: row.entryId,
        scanSummary: row.summary,
        summary: `【游境】${row.displayText}`,
        gameDate: st.year != null ? `${st.year}年${st.month}月${st.day}日` : '',
        spacetime: st,
        yaoPosition: null,
        yaoName: '',
        fromHexagram: null,
        toHexagram: null,
        changedYao: [],
        impactScore: 0,
        isCoreMoment: false,
        updateCount: 1,
        eventType: 'realm',
        beadType: 'realm',
        fleshExcerpt: row.fleshExcerpt || '',
        recallMode: row.recallMode || 'summary',
        realm: row.realm || null,
        targetCharIds: [],
        targetCharNames: [],
        source: 'backend-bead'
      });
    }
    experiences.sort((a, b) => {
      for (const key of ['year', 'month', 'day', 'hour']) {
        const delta = Number(b.spacetime?.[key] || 0) - Number(a.spacetime?.[key] || 0);
        if (delta) return delta;
      }
      return 0;
    });
    if (experiences.length > limit) experiences.length = limit;

    // Y-P3-★2A 生产针（消费侧）：面板拉取后端经历珠——实测锚，勿删
    try {
      probe('经历-面板消费', '角色=' + characterId + ' 珠=' + experiences.length + ' houtian=' + (state?.houtian ? '有' : '无') + ' saveId=' + saveId);
    } catch (_) { /* 埋点静默 */ }

    // 2026-09-08 珠子分类显示：补 targetCharNames（查 Character·"与谁相关"可读名·非 ID）
    try {
      const allIds = [...new Set((experiences || []).flatMap(e => e.targetCharIds || []))];
      if (allIds.length) {
        const Character = require('../models').Character;
        const chars = await Character.find({ _id: { $in: allIds } }).select('_id name').lean();
        const nameMap = new Map(chars.map(c => [String(c._id), c.name || '']));
        experiences.forEach(e => { e.targetCharNames = (e.targetCharIds || []).map(String).map(id => nameMap.get(id) || id); });
      }
    } catch (_) { /* 名字补查失败降级：仅 ID（不影响主链路） */ }

    ResponseUtil.success(res, {
      gameId,
      saveId,
      characterId,
      total: experiences.length,
      experiences,
      // 空壳归一（纪律「勿构造假值」）：recordYaoChange 初始化过 name:'' 的空壳结构，无真实卦名 → null
      acquiredHexagram: state?.acquiredHexagram?.name ? state.acquiredHexagram : null,
      houtian: state?.houtian || null
    });
  } catch (error) {
    Logger.error('[Chronicle V2] experiences/panel 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle/v2/experience-touch
 * MASTER-20260915-CHARCHRONICLE 批三（触动提示卡·CC-6 定音：新只读路由）：
 * 「刚才这一封珠，是否触动了某个角色」——供封珠后弹出的提示卡取数。只读、零 Schema 变更。
 *
 * Query: saveId(必填) · since(必填·ISO 时刻) · limit(可选·默认20·上限50)
 * → { total, touches: [{ entryId, characterId, characterName, yaoPosition, yaoName,
 *                       fromHexagram, toHexagram, summary, gameDate, sceneName, updateCount,
 *                       createdAt, updatedAt }] }
 *
 * ★为什么不能只查 createdAt（本路由最贵的一行）：
 *   经历珠的**同辰同角色同爻位合并分支**（`sameCellBead` 分支·yaoExperienceService.js 原 :589-612）只刷新 `updatedAt`，
 *   `createdAt` 保持不变 ⇒ 只查 createdAt 会**漏报合并型触动**。故必须 `$or` 双分支。
 * ★为什么用「时刻切片」而非「来源关联」：经历珠**不存来源对话珠 id**
 *   （recordCondenseExperience 的 `beadId` 形参只进 probe 日志·未落库）⇒ 只能按时刻切 + 前端去重。
 * ★卦变 from→to 缝合：经历珠自身不带卦名，走 `SaveStateService.getCharacterState(saveId, charId)`
 *   的 `yaoHistory` 按 beadId 映射（与 experiences/panel:1040-1043 同一取法）；取不到 ⇒ null（不构造假值），
 *   卡片侧降级只显爻位。角色数去重后 ≤3 才做缝合（提示卡场景同一次封珠至多几人）。
 */
router.get('/v2/experience-touch', optionalAuth, async (req, res) => {
  try {
    const gameId = req.params.gameId;
    const { saveId, since } = req.query;

    if (!gameId || !saveId || !since) {
      return ResponseUtil.error(res, 'gameId/saveId/since 为必填参数', 400);
    }
    const sinceDate = new Date(since);
    if (Number.isNaN(sinceDate.getTime())) {
      return ResponseUtil.error(res, 'since 不是合法时间', 400);
    }
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);

    const { ChronicleV2 } = require('../models');
    const beads = await ChronicleV2.find({
      gameId,
      saveId,
      eventType: 'experience',
      $or: [
        { createdAt: { $gt: sinceDate } },
        { updatedAt: { $gt: sinceDate } }   // ★合并型触动（只刷 updatedAt）
      ]
    })
      .sort({ updatedAt: 1 })
      .limit(limit)
      .lean();

    // 卦变缝合（按角色去重·N≤3）
    const charIds = [...new Set(beads.map(b => b && b.characterAnchor && b.characterAnchor.characterId).filter(Boolean))].slice(0, 3);
    const yaoByCharBead = {};
    if (charIds.length) {
      try {
        const SaveStateService = require('../services/saveStateService');
        for (const cid of charIds) {
          const st = await SaveStateService.getCharacterState(saveId, cid);
          const map = {};
          for (const h of (st?.yaoHistory || [])) {
            if (h && h.beadId) map[h.beadId] = h;
          }
          yaoByCharBead[cid] = map;
        }
      } catch (e) {
        Logger.warn('[Chronicle V2] experience-touch 卦变缝合失败（降级 null）:', e.message);
      }
    }

    const touches = beads.map(b => {
      const anchor = b.characterAnchor || {};
      const cid = anchor.characterId || '';
      const yc = (yaoByCharBead[cid] || {})[b.entryId] || null;
      return {
        entryId: b.entryId,
        characterId: cid,
        characterName: anchor.characterName || '',
        yaoPosition: b.yaoAnchor?.position ?? null,
        yaoName: b.yaoAnchor?.name || '',
        fromHexagram: yc?.fromHexagram || null,
        toHexagram: yc?.toHexagram || null,
        summary: b.summary || '',
        gameDate: b.gameDate || '',
        sceneName: b.encounter?.locationName || '',
        updateCount: b.versionHistory?.updateCount || 1,
        createdAt: b.createdAt || null,
        updatedAt: b.updatedAt || null
      };
    });

    try {
      const { probe } = require('../utils/probeLogger');
      probe('触动-取数', `saveId=${saveId} since=${sinceDate.toISOString()} 命中=${touches.length} 角色=${charIds.join('、') || '-'}`);
    } catch (_) { /* 埋点静默 */ }

    ResponseUtil.success(res, { total: touches.length, touches });
  } catch (error) {
    Logger.error('[Chronicle V2] experience-touch 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/condensation-chain
 * 凝练链路溯源查询（Task-4.1）
 * Query: entryId(必填), direction(up|down|both), depth(默认3), includeData(false)
 */
const condensationChainService = require('../services/condensationChainService');

router.get('/v2/condensation-chain', optionalAuth, async (req, res) => {
  try {
    const { entryId, direction = 'both', depth = 3, includeData = 'false' } = req.query;

    if (!entryId) {
      return ResponseUtil.error(res, 'entryId 为必填参数', 400);
    }

    const dir = ['up', 'down', 'both'].includes(direction) ? direction : 'both';
    const dep = Math.min(parseInt(depth) || 3, 5); // 最大深度限制5
    const inc = includeData === 'true' || includeData === true;

    const result = await condensationChainService.buildChain(entryId, dir, dep, inc);

    if (result.error) {
      return ResponseUtil.error(res, result.error, 404);
    }

    Logger.info(`[CondensationChain] 链路查询: entryId=${entryId}, direction=${dir}, depth=${dep}, nodes=${result.stats?.totalNodes || 0}`);
    ResponseUtil.success(res, result);
  } catch (error) {
    Logger.error('[CondensationChain] 查询失败:', error);
    ResponseUtil.error(res, '凝练链路查询失败: ' + error.message, 500);
  }
});

/**
 * YAO_TEXTS 状态（2026-06-19 更新）：
 *   - 384 条爻辞已完整填充（64 卦 × 6 爻）
 *   - 命名兼容：已补充 '水火未济' 别名（与 '火水未济' 同源）
 *   - TODO: 待确认所有别名卦象无遗漏后，可考虑删除 includeEmpty 参数
 */

/**
 * GET /api/hexagram/:name/yao-texts
 * 查询指定卦象的六爻爻辞（Task-4.3）
 * Query: includeEmpty=false（默认 true，返回全部）
 */
const { YAO_TEXTS } = require('../constants/trigram-core');

router.get('/hexagram/:name/yao-texts', optionalAuth, async (req, res) => {
  try {
    const { name } = req.params;
    const includeEmpty = req.query.includeEmpty !== 'false';
    
    if (!name) {
      return ResponseUtil.error(res, '卦象名称为必填参数', 400);
    }
    
    const positions = ['初', '二', '三', '四', '五', '上'];
    const result = {
      hexagram: name,
      total: 6,
      filled: 0,
      empty: 0,
      lines: []
    };
    
    for (let i = 0; i < 6; i++) {
      const key = name + '|' + positions[i];
      const entry = YAO_TEXTS[key];
      const text = entry?.original || '';
      
      if (text) result.filled++;
      else result.empty++;
      
      if (includeEmpty || text) {
        result.lines.push({
          position: positions[i],
          positionName: ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'][i],
          text: text || '(爻辞待填充)',
          authorNote: entry?.authorNote || '',
          isFilled: !!text
        });
      }
    }
    
    Logger.info(`[YaoTexts] 查询: ${name}, 填充: ${result.filled}/6`);
    ResponseUtil.success(res, result);
  } catch (error) {
    Logger.error('[YaoTexts] 查询失败:', error);
    ResponseUtil.error(res, '爻辞查询失败: ' + error.message, 500);
  }
});

// ═══════════════════════════════════════════════════════════
// OBJ-RECALL v1.0 新增：应物视角 API 端点
// 文档：docs/归藏/离昭/应物视角六维上下文设计文档_v1.0.md
// ═══════════════════════════════════════════════════════════

/**
 * GET /api/games/:gameId/chronicle-v2/context/object
 * 应物六维上下文查询
 * Query: saveId(必填), objectId(必填), currentYear, currentMonth, currentDay, currentHour, includeEmptyBeads
 */
router.get('/v2/context/object', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const {
      saveId,
      objectId,
      currentYear,
      currentMonth,
      currentDay,
      currentHour,
      includeEmptyBeads
    } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }
    if (!objectId) {
      return ResponseUtil.error(res, 'objectId 为必填参数', 400);
    }

    let currentTime;
    if (currentYear && currentMonth && currentDay && currentHour) {
      currentTime = {
        year: parseInt(currentYear),
        month: parseInt(currentMonth),
        day: parseInt(currentDay),
        hour: parseInt(currentHour)
      };
    } else {
      const { UserSave } = require('../models');
      const save = await UserSave.findById(saveId).lean();
      currentTime = save?.data?.worldState?.gameTime || { year: 1, month: 1, day: 1, hour: 0 };
    }

    const context = await ChronicleQueryEngineV2.queryObjectContext({
      gameId,
      saveId,
      objectId,
      currentTime,
      includeEmptyBeads: includeEmptyBeads === 'true'
    });

    ResponseUtil.success(res, context);
  } catch (error) {
    Logger.error('[Chronicle V2] context/object 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/context/world
 * 世界视角六维上下文查询
 * Query: saveId(必填), currentYear, currentMonth, currentDay, currentHour, includeEmptyPeriods
 *
 * NOTE: 设计文档 v1.0 曾规划独立端点 /v2/world/celestial-history 和 /v2/world/trends，
 * 但当前 celestial/trends 已作为 queryWorldContext 返回体的内置维度统一提供，
 * 无独立调用方。待前端"世界线"页签开工后，如需细粒度加载再拆分。
 * 优先级：P2（暂不施工，2026-06-02 标记）
 */
router.get('/v2/context/world', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const {
      saveId,
      currentYear,
      currentMonth,
      currentDay,
      currentHour,
      includeEmptyPeriods
    } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    let currentTime;
    if (currentYear && currentMonth && currentDay && currentHour) {
      currentTime = {
        year: parseInt(currentYear),
        month: parseInt(currentMonth),
        day: parseInt(currentDay),
        hour: parseInt(currentHour)
      };
    } else {
      const { UserSave } = require('../models');
      const save = await UserSave.findById(saveId).lean();
      currentTime = save?.data?.worldState?.gameTime || { year: 1, month: 1, day: 1, hour: 0 };
    }

    const context = await ChronicleQueryEngineV2.queryWorldContext({
      gameId,
      saveId,
      currentTime,
      includeEmptyPeriods: includeEmptyPeriods === 'true'
    });

    ResponseUtil.success(res, context);
  } catch (error) {
    Logger.error('[Chronicle V2] context/world 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/experiences/object
 * 应物三层漏斗检索
 * Query: saveId(必填), objectId(必填), playerInput, sceneId
 */
router.get('/v2/experiences/object', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, objectId, playerInput, sceneId } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }
    if (!objectId) {
      return ResponseUtil.error(res, 'objectId 为必填参数', 400);
    }

    // 获取场景上下文
    let sceneContext = {};
    let scene = null;
    if (sceneId) {
      const { Scene } = require('../models');
      scene = await Scene.findOne({ gameId, sceneId }).lean();
      if (scene) {
        sceneContext = {
          sceneId: scene.sceneId,
          sceneName: scene.sceneName,
          description: scene.description,
          atmosphere: scene.hourlyAtmosphere?.default || '',
          historicalAura: scene.historicalAura,
          hour: 0
        };
      }
    }

    // 构造应物卦象侧写
    let objectYaoProfile = null;
    const ObjectModel = require('../models/object');
    const obj = await ObjectModel.findOne({ gameId, objectId }).lean();
    if (obj?.congenital) {
      objectYaoProfile = {
        hexagram: obj.congenital.hexagram || '',
        element: obj.congenital.element || ''
      };
    }

    const ExperienceContextBuilder = require('../services/experienceContextBuilder');
    const result = await ExperienceContextBuilder.buildForObject(
      objectId, sceneContext, playerInput || null, req.userId,
      gameId, saveId, objectYaoProfile
    );

    ResponseUtil.success(res, {
      objectId,
      playerInput: playerInput || null,
      sources: {
        exactCount: result.sources.exact.length,
        auraCount: result.sources.aura.length,
        xiangCount: result.sources.xiang.length,
        finalCount: result.sources.final.length
      },
      objectExperiences: result.objectExperiences,
      experiences: result.experiences
    });
  } catch (error) {
    Logger.error('[Chronicle V2] experiences/object 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/experiences/world
 * 世界三层漏斗检索
 * Query: saveId(必填), playerInput, sceneId
 */
router.get('/v2/experiences/world', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, playerInput, sceneId } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    // 获取场景上下文
    let sceneContext = {};
    let scene = null;
    if (sceneId) {
      const { Scene } = require('../models');
      scene = await Scene.findOne({ gameId, sceneId }).lean();
      if (scene) {
        sceneContext = {
          sceneId: scene.sceneId,
          sceneName: scene.sceneName,
          description: scene.description,
          atmosphere: scene.hourlyAtmosphere?.default || '',
          historicalAura: scene.historicalAura,
          hour: 0
        };
      }
    }

    // 构造世界卦象侧写（从当前天象推导）
    let worldYaoProfile = null;
    try {
      const currentCelestial = await ChronicleQueryEngineV2._queryCurrentCelestial(gameId, saveId);
      if (currentCelestial?.composite) {
        worldYaoProfile = {
          hexagram: currentCelestial.composite.hexagram || '',
          element: currentCelestial.composite.element || '',
          gameId,
          saveId
        };
      }
    } catch (e) {
      Logger.warn('[Chronicle V2] 世界漏斗天象推导失败:', e.message);
    }

    const ExperienceContextBuilder = require('../services/experienceContextBuilder');
    const result = await ExperienceContextBuilder.buildForWorld(
      sceneContext, playerInput || null, req.userId,
      gameId, saveId, worldYaoProfile
    );

    ResponseUtil.success(res, {
      playerInput: playerInput || null,
      sources: {
        exactCount: result.sources.exact.length,
        auraCount: result.sources.aura.length,
        xiangCount: result.sources.xiang.length,
        finalCount: result.sources.final.length
      },
      worldExperiences: result.worldExperiences
    });
  } catch (error) {
    Logger.error('[Chronicle V2] experiences/world 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/experiences/player
 * 玩家视角三层漏斗检索
 *
 * 查询参数:
 *   - saveId: 存档ID（必需）
 *   - playerInput: 玩家输入（可选，用于第一层精确匹配）
 *   - sceneId: 场景ID（可选，用于构造场景上下文）
 *
 * 返回:
 *   {
 *     sources: { exactCount, auraCount, patternCount, xiangCount, finalCount },
 *     playerExperiences: { inputMatches, matchedKeywords, auraMatched, patternsDetected, patternDescriptions, xiangMatched },
 *     experiences: [...]
 *   }
 */
router.get('/v2/experiences/player', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, playerInput, sceneId } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    // 获取场景上下文（可选）
    let sceneContext = {};
    if (sceneId) {
      const { Scene } = require('../models');
      const scene = await Scene.findOne({ gameId, sceneId }).lean();
      if (scene) {
        sceneContext = {
          sceneId: scene.sceneId,
          sceneName: scene.sceneName,
          description: scene.description,
          atmosphere: scene.hourlyAtmosphere?.default || '',
          historicalAura: scene.historicalAura,
          hour: 0
        };
      }
    }

    // 获取玩家卦象侧写
    let playerYaoProfile = null;
    try {
      const { UserSave } = require('../models');
      const save = await UserSave.findById(saveId).select('data.userCharacter.yaoProfile').lean();
      if (save?.data?.userCharacter?.yaoProfile) {
        playerYaoProfile = save.data.userCharacter.yaoProfile;
      }
    } catch (e) {
      Logger.warn('[Chronicle V2] 玩家卦象侧写获取失败:', e.message);
    }

    const ExperienceContextBuilder = require('../services/experienceContextBuilder');
    const result = await ExperienceContextBuilder.buildForPlayer(
      saveId, sceneContext, playerInput || null,
      req.userId, gameId, playerYaoProfile
    );

    ResponseUtil.success(res, {
      playerInput: playerInput || null,
      sources: {
        exactCount: result.sources.exact.length,
        auraCount: result.sources.aura.length,
        patternCount: result.sources.pattern.length,
        xiangCount: result.sources.xiang.length,
        finalCount: result.sources.final.length
      },
      playerExperiences: result.playerExperiences,
      experiences: result.experiences
    });
  } catch (error) {
    Logger.error('[Chronicle V2] experiences/player 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/object/:objectId/ownership-history
 * 应物归属变迁链查询
 * Query: saveId(必填)
 */
router.get('/v2/object/:objectId/ownership-history', optionalAuth, async (req, res) => {
  try {
    const { gameId, objectId } = req.params;
    const { saveId } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    const history = await ChronicleQueryEngineV2.queryObjectOwnershipHistory({ saveId, objectId });

    ResponseUtil.success(res, {
      objectId,
      saveId,
      totalTransfers: history.length > 0 ? history.length - 1 : 0,
      history
    });
  } catch (error) {
    Logger.error('[Chronicle V2] ownership-history 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle-v2/object/:objectId/state-transitions
 * 应物六态推进轨迹查询
 * Query: saveId(必填)
 */
router.get('/v2/object/:objectId/state-transitions', optionalAuth, async (req, res) => {
  try {
    const { gameId, objectId } = req.params;
    const { saveId } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    const transitions = await ChronicleQueryEngineV2.queryObjectStateTransitions({ gameId, saveId, objectId });

    ResponseUtil.success(res, {
      objectId,
      saveId,
      currentState: transitions.current,
      transitionCount: transitions.history.length,
      history: transitions.history
    });
  } catch (error) {
    Logger.error('[Chronicle V2] state-transitions 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

// ═══════════════════════════════════════════════════════════
// Phase VRC-B4 新增：观测台世界心跳 / 天下大势查询端点
// ═══════════════════════════════════════════════════════════

/**
 * GET /api/games/:gameId/chronicle/v2/world/heartbeat
 * 世界心跳面板数据：实时事件流、灵气潮汐、势力变化、天灾预警
 * Query: saveId(必填), limit(默认 20)
 */
router.get('/v2/world/heartbeat', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, limit = 20 } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    const { UserSave, ChronicleV2 } = require('../models');
    const save = await UserSave.findById(saveId).lean();
    const currentTime = save?.data?.worldState?.gameTime || { year: 1, month: 1, day: 1, hour: 0 };

    // 获取最近世界事件（按 spacetime 倒序，与前端时间倒序展示一致）
    const rawEvents = await ChronicleV2.find({
      gameId,
      saveId,
      ownerType: 'world',
      eventType: { $in: ['world_event', 'qi_tide', 'faction_change', 'catastrophe', 'celestial_change'] }
    })
      .sort([
        ['spacetime.year', -1],
        ['spacetime.month', -1],
        ['spacetime.day', -1],
        ['spacetime.hour', -1]
      ])
      .limit(parseInt(limit))
      .lean();

    // 格式化事件流（兼容前端多字段名回退）
    const events = rawEvents.map(b => ({
      timestamp: b.createdAt,
      time: b.spacetime ? `${b.spacetime.year}-${b.spacetime.month}-${b.spacetime.day} ${b.spacetime.hour}时` : '',
      type: b.eventType,
      eventType: b.eventType,
      summary: b.summary || '',
      description: b.flesh || b.summary || '',
      severity: b.metadata?._severity || b.metadata?.severity || 'minor'
    }));

    // 灵气潮汐：从 celestial_change / qi_tide 珠子提取浓度历史
    const qiBeads = rawEvents.filter(b => b.eventType === 'qi_tide' || b.eventType === 'celestial_change');
    const concentrationHistory = qiBeads.map(b => {
      const meta = b.metadata || {};
      const raw = meta.concentration || meta.qiConcentration || meta.currentConcentration ||
                  b.narrativeContext?.concentration || b.narrativeContext?.qiConcentration;
      return typeof raw === 'number' && !isNaN(raw) ? Math.max(0, Math.min(100, raw)) : 50;
    });
    const currentConcentration = concentrationHistory.length > 0 ? concentrationHistory[0] : 50;

    // 势力变化
    const factionBeads = rawEvents.filter(b => b.eventType === 'faction_change');
    const factions = factionBeads.map(b => ({
      factionName: b.metadata?._factionName || b.metadata?.factionName || b.metadata?.faction || '未知势力',
      name: b.metadata?._factionName || b.metadata?.factionName || b.metadata?.faction || '未知势力',
      change: typeof b.metadata?.change === 'number' ? b.metadata.change : 0,
      trend: b.metadata?.trend || '持平'
    }));

    // 观外 P3 消费修复（2026-08-18 消费暗卫必修）：势力月珠 ownerType='faction'
    // 不属于世界事件流查询（ownerType='world' 白名单），单独查询并入面板
    const factionMonthBeads = await ChronicleV2.find({
      gameId,
      saveId,
      ownerType: 'faction',
      eventType: 'faction_month'
    })
      .sort([['spacetime.year', -1], ['spacetime.month', -1]])
      .limit(12)
      .lean();

    const factionMonthReports = factionMonthBeads.map(b => ({
      factionName: b.factionAnchor?.factionName || b.ownerId,
      year: b.spacetime?.year,
      month: b.spacetime?.month,
      summary: b.summary || '',
      changeCount: b.metadata?._factionChangeCount || 0,
      triggerCounts: b.metadata?._triggerCounts || {}
    }));

    probe('P3-消费-心跳面板', `: 事件流=${events.length} 势力动态=${factions.length} 势力月报=${factionMonthReports.length}`);

    // 天灾预警：取最新一条 catastrophe
    const cataBeads = rawEvents.filter(b => b.eventType === 'catastrophe');
    const catastrophe = cataBeads.length > 0 ? {
      title: cataBeads[0].summary || '天灾预警',
      description: cataBeads[0].flesh || cataBeads[0].summary || '暂无详情',
      summary: cataBeads[0].summary || '',
      level: cataBeads[0].metadata?._severity || cataBeads[0].metadata?.severity || 'warning',
      severity: cataBeads[0].metadata?._severity || cataBeads[0].metadata?.severity || 'warning',
      region: cataBeads[0].metadata?.region || '全域'
    } : null;

    ResponseUtil.success(res, {
      events,
      heartbeatEvents: events,
      qiTide: {
        currentConcentration,
        concentrationHistory,
        current: currentConcentration,
        history: concentrationHistory
      },
      qiField: {
        currentConcentration,
        concentrationHistory
      },
      factions,
      factionChanges: factions,
      factionMonthReports,
      catastrophe,
      catastropheAlert: catastrophe,
      _meta: {
        currentTime,
        queriedAt: new Date().toISOString()
      }
    });
  } catch (error) {
    Logger.error('[Chronicle V2] world heartbeat 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

/**
 * GET /api/games/:gameId/chronicle/v2/world/synthesis
 * 天下大势面板数据：年度趋势摘要、触发事件链、影响范围评估
 * Query: saveId(必填)
 */
router.get('/v2/world/synthesis', optionalAuth, async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    }

    const { UserSave } = require('../models');
    const save = await UserSave.findById(saveId).lean();
    const currentTime = save?.data?.worldState?.gameTime || { year: 1, month: 1, day: 1, hour: 0 };

    const [trends, celestialHistory] = await Promise.all([
      ChronicleQueryEngineV2.queryWorldTrends({ gameId, saveId, currentTime }),
      ChronicleQueryEngineV2.queryWorldCelestialHistory({ gameId, saveId, limit: 10 })
    ]);

    // 事件链：天象变迁 + 势力异动
    const eventChain = [
      ...celestialHistory.map(b => ({
        summary: b.summary || '天象变迁',
        title: b.summary || '天象变迁',
        type: 'celestial_change',
        eventType: 'celestial_change',
        time: b.spacetime ? `${b.spacetime.year}-${b.spacetime.month}-${b.spacetime.day}` : '',
        timestamp: b.spacetime,
        impact: b.trigger || '天象变迁',
        description: b.summary || '',
        scope: '全域'
      }))
    ];

    // 天下大势摘要
    const summary = `当今天下，${trends.dominantHexagram || '未知'}卦主势，${trends.dominantElement || '未知'}气盛行。` +
      `本年共${trends.totalEvents || 0}件世界事件，天变${trends.celestialChanges || 0}次，势力异动${trends.factionChanges || 0}次，` +
      `主天气为${trends.dominantWeather || '寻常'}。`;

    const severity = (trends.celestialChanges || 0) > 3 ? 'critical' :
      (trends.celestialChanges || 0) > 0 ? 'warning' : 'normal';

    ResponseUtil.success(res, {
      summary,
      worldSummary: summary,
      narrative: summary,
      dominantDimension: trends.dominantHexagram || '无主导维度',
      dominant: trends.dominantHexagram || '无主导维度',
      synthesisMethod: '年度事件聚合 · 天象主导维度',
      method: '年度事件聚合 · 天象主导维度',
      eventChain,
      chain: eventChain,
      events: eventChain,
      impact: {
        scope: '全域',
        severity,
        score: Math.min((trends.totalEvents || 0) * 5, 100),
        year: trends.year || currentTime.year,
        distributions: {
          hexagram: trends.hexagramDistribution || {},
          element: trends.elementDistribution || {},
          weather: trends.weatherDistribution || {}
        }
      },
      _meta: {
        currentTime,
        queriedAt: new Date().toISOString()
      }
    });
  } catch (error) {
    Logger.error('[Chronicle V2] world synthesis 查询失败:', error);
    ResponseUtil.error(res, '查询失败', 500);
  }
});

// ═══════════════════════════════════════════════════════════
// Phase B-1 新增：作者标记世界事件 API
// ═══════════════════════════════════════════════════════════

/**
 * POST /api/games/:gameId/chronicle/v2/world/events
 * 作者手动标记世界事件
 */
router.post('/v2/world/events', optionalAuth, validateBody(chronicleSchemas.recordWorldEvent), async (req, res) => {
  try {
    const { gameId } = req.params;
    const { saveId, type, summary, narrativeContext, worldState, celestial, userId } = req.body;

    // 必填校验
    if (!saveId) return ResponseUtil.error(res, 'saveId 为必填参数', 400);
    if (!type) return ResponseUtil.error(res, 'type 为必填参数', 400);
    if (!summary) return ResponseUtil.error(res, 'summary 为必填参数', 400);

    // type 枚举校验
    const validTypes = ['celestial_change', 'qi_tide', 'faction_change', 'catastrophe', 'world_event', 'silence'];
    if (!validTypes.includes(type)) {
      return ResponseUtil.error(res, `type 必须是以下之一: ${validTypes.join(', ')}`, 400);
    }

    // 如果调用方未提供 worldState，自动从存档查询
    let resolvedWorldState = worldState || null;
    if (!resolvedWorldState && saveId) {
      try {
        const { UserSave } = require('../models');
        const saveDoc = await UserSave.findById(saveId).lean();
        if (saveDoc && saveDoc.data && saveDoc.data.worldState) {
          resolvedWorldState = saveDoc.data.worldState;
        }
      } catch (e) {
        Logger.warn('[Chronicle V2] 查询存档 worldState 失败:', e.message);
      }
    }

    const chronicleService = require('../services/chronicleService');
    const bead = await chronicleService.recordWorldEvent({
      gameId,
      saveId,
      type,
      summary,
      narrativeContext: narrativeContext || {},
      worldState: resolvedWorldState,
      celestial: celestial || null,
      userId: userId || req.userId || null,
      source: 'author'
    });

    if (!bead) {
      return ResponseUtil.error(res, '世界事件写入失败', 500);
    }

    Logger.info(`[Chronicle V2] 作者标记世界事件: ${bead.entryId}, type=${type}`);
    ResponseUtil.success(res, bead);
  } catch (error) {
    Logger.error('[Chronicle V2] 世界事件写入失败:', error);
    ResponseUtil.error(res, '写入失败: ' + error.message, 500);
  }
});

module.exports = router;
