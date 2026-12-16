/**
 * 应物系统路由 - Object/Image V1.0
 * 应物是不会说话的角色，与角色共享象核语法，但只占 reflect() 接口。
 * 三定（作者压缩）：先天炁、皇极锚、象位势 | 六态（物命之流）：源→缘→用→转→名→归
 */

const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Logger = require('../utils/logger');
const { validateBody } = require('../middleware/validator');
const { objectSchemas } = require('../validators');

// ─── 模型获取 ───
const getObjectModel = () => {
  try {
    return mongoose.model('Object');
  } catch (e) {
    return require('../models/object');
  }
};

// ChronicleV2 查询引擎（非阻塞加载，失败时降级）
let chronicleQueryEngineV2 = null;
try { chronicleQueryEngineV2 = require('../services/chronicleQueryEngineV2'); }
catch (e) { Logger.warn('[Objects] chronicleQueryEngineV2 未加载，reflection 查询将降级'); }

// ─── 辅助函数 ───
function generateObjectId(name) {
  const safeName = (name || '未命名').replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').slice(0, 16);
  return `obj_${safeName}_${Date.now()}`;
}

function parseTimeRange(timeRange) {
  if (!timeRange) return null;
  const match = timeRange.match(/^-?(\d+)([dmy])$/);
  if (!match) return null;
  const ms = { d: 86400000, m: 2592000000, y: 31536000000 };
  return new Date(Date.now() - parseInt(match[1]) * ms[match[2]]);
}

/**
 * 规范化 congenital 数据（兼容旧格式）
 * 旧格式: { hexagram: '乾', element: '金', potential: '潜→飞' }
 * 新格式: { hexagram: { name, symbol, upperTrigram, lowerTrigram }, hexagramText, sixYao, element, potential }
 */
function _normalizeCongenital(congenital) {
  if (!congenital) {
    return {
      hexagram: { name: '', symbol: '', upperTrigram: '乾', lowerTrigram: '乾' },
      hexagramText: { original: '', translation: '' },
      sixYao: [],
      element: '金',
      potential: '初'
    };
  }

  // 兼容旧格式：hexagram 为字符串
  const hexagramInput = congenital.hexagram;
  let hexagramObj;
  if (typeof hexagramInput === 'string') {
    hexagramObj = { name: hexagramInput, symbol: '', upperTrigram: hexagramInput, lowerTrigram: hexagramInput };
  } else if (hexagramInput && typeof hexagramInput === 'object') {
    hexagramObj = {
      name: hexagramInput.name || '',
      symbol: hexagramInput.symbol || '',
      upperTrigram: hexagramInput.upperTrigram || '乾',
      lowerTrigram: hexagramInput.lowerTrigram || '乾'
    };
  } else {
    hexagramObj = { name: '', symbol: '', upperTrigram: '乾', lowerTrigram: '乾' };
  }

  return {
    hexagram: hexagramObj,
    hexagramText: {
      original: congenital.hexagramText?.original || '',
      translation: congenital.hexagramText?.translation || ''
    },
    sixYao: Array.isArray(congenital.sixYao) ? congenital.sixYao : [],
    element: congenital.element || '金',
    potential: congenital.potential || '初',
    // Task-OBJ-01: 物态分类，有形/无形
    formType: congenital.formType || 'tangible'
  };
}

// ─── CRUD ───

/**
 * 规范化单条承载票据（TD-20261108-YINGWU-Y5 件①）
 * 白名单逐键映射：`_id`/`__v` 等客户端附带键不落库；from/to/sceneId/note 缺省 ''
 */
function _normalizeBearerEntry(entry) {
  const b = entry || {};
  return {
    bearerType: b.bearerType,
    bearerId: b.bearerId,
    from: b.from || '',
    to: b.to || '',
    // ★Y-5e（雷 2026-11-09「要结构化坐标」）：八层坐标白名单透传（Joi 已验形状；缺省=undefined 不挂空壳）
    fromTime: (b.fromTime && typeof b.fromTime === 'object') ? b.fromTime : undefined,
    toTime: (b.toTime && typeof b.toTime === 'object') ? b.toTime : undefined,
    sceneId: b.sceneId || '',
    note: b.note || ''
  };
}

/** ★Y-5e：承载年代范围校验——[应物诞生锚, 游戏开场]（本世界开场=大荒历 1270000 年 1 月 1 日）
 *  只校验带结构化坐标的条目；文本时代（无坐标）不拦（作者自由叙事）。 */
const BEARER_OPENING_TOTAL = 1270000 - 1;
function _bearerTotalYears(h) {
  if (!h || typeof h !== 'object') return null;
  const { toTotalYears } = require('../config/time-hierarchy');
  return toTotalYears(h);
}
/** 世界开场（权威：CalendarConfig；取不到回退本世界 1270000-1-1） */
async function _getWorldOpening(gameId) {
  try {
    const Models = require('../models');
    const cfg = await Models.CalendarConfig.findOne({ gameId }).lean();
    if (cfg && cfg.startTime) {
      return {
        origin: cfg.origin || 1, epoch: cfg.epoch || 1, cycle: cfg.cycle || 1, era: cfg.era || 1,
        year: cfg.startTime.year || 3421, month: cfg.startTime.month || 1,
        day: cfg.startTime.day || 1, hour: cfg.startTime.hour || 0
      };
    }
  } catch (_) { /* 回退常量 */ }
  return { origin: 1, epoch: 1, cycle: 1, era: 1, year: 1270000, month: 1, day: 1, hour: 0 };
}
function _checkBearerTimeRange(entries, birthTime, opening) {
  const lo = _bearerTotalYears(birthTime) ?? 0;
  const hi = Math.max(lo, _bearerTotalYears(opening) ?? BEARER_OPENING_TOTAL);
  for (const b of Array.isArray(entries) ? entries : []) {
    for (const key of ['fromTime', 'toTime']) {
      const h = b && b[key];
      if (!h) continue;
      const v = _bearerTotalYears(h);
      if (v === null) continue;
      if (v < lo) return `承载年代早于应物诞生锚（大荒历${Math.floor(lo + 1)}年）——${key}不可选更早`;
      if (v > hi) return `承载年代晚于游戏开场（大荒历${Math.floor(hi + 1)}年）——${key}不可晚于开场`;
    }
  }
  return null;
}

/** ★Y-4c：fameScope 规范化——kind=faction 保留 factionId；其余 kind 清空 factionId（防残留·Joi 只保形状） */
function _normalizeFameScope(input) {
  if (!input || typeof input !== "object") return undefined;
  const kind = input.kind;
  if (!["private", "faction", "world"].includes(kind)) return undefined;
  return { kind, factionId: kind === "faction" ? String(input.factionId || "") : "" };
}

/** GET /api/objects - 获取应物列表（按 gameId 隔离） */
router.get('/', async (req, res) => {
  try {
    const { isVisible, currentSceneId, limit, saveId, gameId } = req.query;
    if (!gameId) {
      return res.status(400).json({ success: false, message: 'gameId 必填' });
    }
    const query = { gameId };
    if (isVisible !== undefined) query.isVisible = isVisible === 'true';
    if (currentSceneId) query.currentSceneId = currentSceneId;

    const ObjectModel = getObjectModel();
    const objects = await ObjectModel.find(query)
      .sort({ createdAt: -1 })
      .limit(Math.min(parseInt(limit, 10) || 200, 500));

    let mergedObjects = objects.map(o => o.toObject());

    // 如果传入 saveId，合并后天状态
    if (saveId) {
      const SaveStateService = require('../services/saveStateService');
      mergedObjects = await Promise.all(objects.map(async obj => {
        const instance = await SaveStateService.getObjectInstance(saveId, obj.objectId);
        // 当存档中无后天实例时，用初始归属作为 fallback
        const ownership = instance?.ownership || {
          ownerType: obj.initialOwnerType || 'unowned',
          ownerId: obj.initialOwnerId || '',
          acquiredAt: new Date()
        };
        return {
          ...obj.toObject(),
          _instance: instance || {
            ownership,
            sixStates: obj.sixStates,
            currentSceneId: obj.currentSceneId || '',
            currentLocation: obj.currentLocation || ''
          },  // 后天状态挂载（含 fallback）
          _ownership: ownership  // Task-OBJ-03
        };
      }));
    }

    Logger.info(`[Objects] 列表查询: count=${objects.length}${saveId ? ', saveId=' + saveId : ''}`);
    res.json({ success: true, data: mergedObjects, count: mergedObjects.length });
  } catch (error) {
    Logger.error('[Objects] 列表查询失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

/** POST /api/objects - 创建应物 */
router.post('/', validateBody(objectSchemas.createObject), async (req, res) => {
  try {
    const ObjectModel = getObjectModel();
    const { name, congenital, birthTime, currentSceneId, currentLocation, isVisible, gameId, defaultSceneId, defaultLocation } = req.body;
    if (!gameId) return res.status(400).json({ success: false, message: 'gameId 必填' });
    if (!name) return res.status(400).json({ success: false, message: '应物名称不能为空' });

    // 规范化 congenital 数据（兼容旧格式字符串 hexagram）
    const normalizedCongenital = _normalizeCongenital(congenital);

    // ★Y-5e：POST 承载年代范围校验（早于诞生锚/晚于开场 ⇒ 400）
    {
      const bt = birthTime ? {
        origin: birthTime.origin || 1, epoch: birthTime.epoch || 1, cycle: birthTime.cycle || 1,
        era: birthTime.era || 1, year: birthTime.year || 1, month: birthTime.month || 1,
        day: birthTime.day || 1, hour: birthTime.hour || 0
      } : null;
      const opening = await _getWorldOpening(gameId);
      const rangeErr = _checkBearerTimeRange(
        Array.isArray(req.body.bearerHistory) ? req.body.bearerHistory.map(_normalizeBearerEntry) : [], bt, opening);
      if (rangeErr) return res.status(400).json({ success: false, message: rangeErr });
    }

    const object = await ObjectModel.create({
      gameId,
      objectId: generateObjectId(name), name,
      congenital: normalizedCongenital,
      // ★TD-20261108-YINGWU-Y5 件①（BUG-04 路由半边）：八层全写——此前只写 year/month/day/hour 四层，
      //   元/会/运/世被**路由层**再裁一次（Joi 已放行）⇒ 作者填的皇极锚四层静默归 1。
      //   值缺省 1/1/1/1/1/1/0（与 SpacetimeSchema 的 default 1 / hour 0 对齐）。
      birthTime: {
        origin: birthTime?.origin || 1,
        epoch:  birthTime?.epoch  || 1,
        cycle:  birthTime?.cycle  || 1,
        era:    birthTime?.era    || 1,
        year:   birthTime?.year   || 1,
        month:  birthTime?.month  || 1,
        day:    birthTime?.day    || 1,
        hour:   birthTime?.hour   || 0
      },
      // ★Y-4c：物之名初始闻名域（起点·非进程）——显式规范，防 factionId 残留
      fameScope: _normalizeFameScope(req.body.fameScope),
      // ★TD-20261108-YINGWU-Y5 件①：模板级来历链（显式逐键映射 ⇒ 客户端多带的键（如 `_id`）不落库）
      bearerHistory: Array.isArray(req.body.bearerHistory) ? req.body.bearerHistory.map(_normalizeBearerEntry) : [],
      currentSceneId: currentSceneId || '', currentLocation: currentLocation || '',
      defaultSceneId: defaultSceneId || '', defaultLocation: defaultLocation || '',
      initialOwnerId: req.body.initialOwnerId || '',
      initialOwnerType: req.body.initialOwnerType || 'unowned',
      isVisible: isVisible !== undefined ? isVisible : true,
      // ★TD-20261108-YINGWU-Y5 件③（BUG-09）：铸生首条 reason = `creation`（此前写 'observerUsed'
      //   ⇒ 铸生被记为「被观照使用」，而前端文案表为 `creation` 备了「铸生立成」却永不命中）。
      //   同步：`models/object.js` stateHistoryEntrySchema.reason enum 已加 'creation'。
      sixStates: { current: 1, history: [{ state: 1, reflectionId: 'init', timestamp: new Date(), reason: 'creation' }] }
    });

    Logger.info(`[Objects] 创建: ${object.objectId}`);
    res.json({ success: true, message: '应物创建成功', data: { id: object._id, name: object.name, objectId: object.objectId } });
  } catch (error) {
    Logger.error('[Objects] 创建失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

/** GET /api/objects/:id - 查询应物 */
router.get('/:id', async (req, res) => {
  try {
    const { saveId, gameId } = req.query;
    if (!gameId) return res.status(400).json({ success: false, message: 'gameId 必填' });
    const object = await getObjectModel().findOne({ _id: req.params.id, gameId });
    if (!object) return res.status(404).json({ success: false, message: '应物未找到' });

    // 如果传入 saveId，合并后天状态
    if (saveId) {
      const SaveStateService = require('../services/saveStateService');
      const instance = await SaveStateService.getObjectInstance(saveId, object.objectId);
      return res.json({
        success: true,
        data: { ...object.toObject(), _instance: instance }
      });
    }

    res.json({ success: true, data: object });
  } catch (error) {
    Logger.error('[Objects] 查询失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

/** PUT /api/objects/:id - 更新应物（禁止修改六态） */
router.put('/:id', validateBody(objectSchemas.updateObject), async (req, res) => {
  try {
    const ObjectModel = getObjectModel();
    const data = req.body;
    const { gameId } = data;
    if (!gameId) return res.status(400).json({ success: false, message: 'gameId 必填' });

    // ★TD-20261108-YINGWU-Y5 件③（DEAD-11）：原此处有 `if (data.sixStates !== undefined …) return 403`
    //   分支，但它在 `validateBody(updateObject)` **之后** ⇒ Joi 的 `sixStates: forbidden`
    //   总是先拦（400 + 同一句文案）⇒ 该分支**不可达**（P1 DEAD-11）。本批只留 Joi 一闸（单点），
    //   行为不变（此前实际生效的也是 Joi 闸）。

    // 白名单字段提取
    // ★TD-20261108-YINGWU-Y5 件①：加 `bearerHistory`——不加则编辑面「承载链」整链提交被**第二次**剥掉
    const allowedFields = ['name', 'congenital', 'birthTime', 'currentSceneId', 'currentLocation', 'defaultSceneId', 'defaultLocation', 'initialOwnerId', 'initialOwnerType', 'isVisible', 'bearerHistory', 'fameScope'];
    const updateData = {};
    for (const field of allowedFields) {
      if (data[field] !== undefined) updateData[field] = data[field];
    }

    // ★Y-4c：fameScope 规范化（kind=faction 之外清空 factionId）
    if (updateData.fameScope) updateData.fameScope = _normalizeFameScope(updateData.fameScope);
    // ★TD-20261108-YINGWU-Y5 件①：承载链 = **整链替换**（显式逐键映射，防客户端附带键落库）
    if (Array.isArray(updateData.bearerHistory)) {
      updateData.bearerHistory = updateData.bearerHistory.map(_normalizeBearerEntry);
    }

    // ★Y-5e：PUT 承载年代范围校验（有 bearerHistory 时；birthTime 取请求值或旧值）
    if (Array.isArray(updateData.bearerHistory)) {
      const exists = await ObjectModel.findOne({ _id: req.params.id, gameId }).lean();
      const bt = updateData.birthTime || (exists && exists.birthTime) || null;
      const opening = await _getWorldOpening(gameId);
      const rangeErr = _checkBearerTimeRange(updateData.bearerHistory, bt, opening);
      if (rangeErr) return res.status(400).json({ success: false, message: rangeErr });
    }

    // congenital 增量更新（V2.0 支持 hexagram 对象 / hexagramText / sixYao）
    if (updateData.congenital) {
      const old = await ObjectModel.findOne({ _id: req.params.id, gameId });
      if (old) {
        const oldC = old.congenital || {};
        // 兼容旧数据：hexagram 可能是字符串
        const oldHexagram = (typeof oldC.hexagram === 'string')
          ? { name: oldC.hexagram, symbol: '', upperTrigram: oldC.hexagram, lowerTrigram: oldC.hexagram }
          : { name: '', symbol: '', upperTrigram: '乾', lowerTrigram: '乾', ...oldC.hexagram };

        const newHexagram = updateData.congenital.hexagram || {};
        const newHexagramText = updateData.congenital.hexagramText || {};
        const newSixYao = updateData.congenital.sixYao || oldC.sixYao || [];

        updateData.congenital = {
          hexagram: {
            name: newHexagram.name !== undefined ? newHexagram.name : oldHexagram.name,
            symbol: newHexagram.symbol !== undefined ? newHexagram.symbol : oldHexagram.symbol,
            upperTrigram: newHexagram.upperTrigram || oldHexagram.upperTrigram || '乾',
            lowerTrigram: newHexagram.lowerTrigram || oldHexagram.lowerTrigram || '乾'
          },
          hexagramText: {
            original: newHexagramText.original !== undefined ? newHexagramText.original : (oldC.hexagramText?.original || ''),
            translation: newHexagramText.translation !== undefined ? newHexagramText.translation : (oldC.hexagramText?.translation || '')
          },
          sixYao: Array.isArray(newSixYao) ? newSixYao : [],
          element: updateData.congenital.element || oldC.element || '金',
          potential: updateData.congenital.potential || oldC.potential || '初',
          // Task-OBJ-01: 物态分类增量更新，不传则保留旧值
          formType: updateData.congenital.formType || oldC.formType || 'tangible'
        };
      }
    }

    const object = await ObjectModel.findOneAndUpdate({ _id: req.params.id, gameId }, updateData, { new: true });
    if (!object) return res.status(404).json({ success: false, message: '应物不存在或不属于当前游戏' });

    Logger.info(`[Objects] 更新: ${object.objectId}`);
    res.json({ success: true, message: '应物更新成功', data: object });
  } catch (error) {
    Logger.error('[Objects] 更新失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

/** DELETE /api/objects/:id - 软删除（标记 isVisible=false，不物理删除） */
router.delete('/:id', async (req, res) => {
  try {
    const { gameId } = req.query;
    if (!gameId) return res.status(400).json({ success: false, message: 'gameId 必填' });
    const object = await getObjectModel().findOneAndUpdate(
      { _id: req.params.id, gameId }, { isVisible: false }, { new: true }
    );
    if (!object) return res.status(404).json({ success: false, message: '应物未找到' });
    Logger.info(`[Objects] 软删除: ${object.objectId}`);
    res.json({ success: true, message: '应物已软删除', data: { id: object._id, objectId: object.objectId } });
  } catch (error) {
    Logger.error('[Objects] 软删除失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

// ─── 六态历史 ───

/** GET /api/objects/:id/state-history - 六态变更历史 */
router.get('/:id/state-history', async (req, res) => {
  try {
    const { gameId, saveId } = req.query;
    if (!gameId) return res.status(400).json({ success: false, message: 'gameId 必填' });
    const object = await getObjectModel().findOne({ _id: req.params.id, gameId });
    if (!object) return res.status(404).json({ success: false, message: '应物未找到' });
    // ★Y-4b-1 T2（Q3「档级为准」读侧收口·写侧不动）：带 saveId 时优先读档级实例六态，无实例回模板。
    let sixStates = object.sixStates || {};
    let source = 'template';
    if (saveId) {
      try {
        const SaveStateService = require('../services/saveStateService');
        const inst = await SaveStateService.getObjectInstance(saveId, object.objectId);
        // ★P1 一手：档级 sixStates 生产端**基本恒默认**（recordObjectReflection 零生产调用方；
        //   _newObjectInstance 写 {current:1, history:[]}）⇒ 若一律优先会把「模板 N」盖成「档级 1」。
        //   故只认**非默认档级**（有历史 或 current≠1）为权威；默认档级视为「未写档级」⇒ 回模板。
        const instHasRealState = inst && inst.sixStates
          && (((inst.sixStates.history || []).length > 0) || (Number(inst.sixStates.current) > 1));
        if (instHasRealState) {
          sixStates = inst.sixStates;
          source = 'instance';
        }
      } catch (instErr) {
        Logger.warn('[Objects] state-history 读档级实例失败（回退模板）:', instErr.message);
      }
    }
    const history = sixStates.history || [];
    res.json({ success: true, data: { objectId: object.objectId, name: object.name, currentState: sixStates.current || 1, history, count: history.length, source } });
  } catch (error) {
    Logger.error('[Objects] 六态历史失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

/** POST /api/objects/:id/ownership - 变更应物归属 */
router.post('/:id/ownership', async (req, res) => {
  try {
    const { saveId, target, reason, reflectionId, gameId } = req.body;
    if (!gameId) return res.status(400).json({ success: false, message: 'gameId 必填' });
    if (!saveId || !target?.ownerType) {
      return res.status(400).json({ success: false, message: 'saveId 和 target.ownerType 必填' });
    }

    // 验证应物存在
    const object = await getObjectModel().findOne({ _id: req.params.id, gameId });
    if (!object) return res.status(404).json({ success: false, message: '应物未找到' });

    const SaveStateService = require('../services/saveStateService');
    const ownership = await SaveStateService.transferOwnership(
      saveId, gameId, object.objectId, target, reason || 'transfer', reflectionId || ''
    );

    Logger.info(`[Objects] 归属变更: ${object.objectId} -> ${target.ownerType}:${target.ownerId}`);
    res.json({ success: true, data: ownership });
  } catch (error) {
    Logger.error('[Objects] 归属变更失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});


/** POST /api/objects/:id/recognize - 认出闸 A 案（作者面·幂等·复用 yaobian+source=recognition）
 *  ★雷 2026-11-13 定音（A+B·信息传递的不对称性）：认出事件 = 秘密体质知情门槛的证据源。
 */
router.post('/:id/recognize', async (req, res) => {
  // ★⑤乙（2026-11-14 雷批「用乙方案·做好埋点和侦察」）：玩法面「端详」产米的**侦察埋点**（恒打含 0）。
  //   侦察链三道：`应物-端详`（本埋点·入口与结果）→ `体质-认出`（service 落珠）→ `应物-闻名 … 亲历=是/否`（读侧消费）。
  //   见到"结果=拒绝"即知闸在哪一道（缺参/物不存在/非角色/落珠失败）。
  const probe = (text) => { try { require('../utils/probeLogger').probe('应物-端详', text); } catch (_) { /* 埋点静默 */ } };
  try {
    const { saveId, recognizerId, gameId } = req.body || {};
    if (!gameId) { probe(`物=${req.params.id} 结果=拒绝 原因=缺gameId`); return res.status(400).json({ success: false, message: 'gameId 必填' }); }
    if (!saveId || !recognizerId) { probe(`物=${req.params.id} 结果=拒绝 原因=缺saveId或认出者`); return res.status(400).json({ success: false, message: 'saveId 和 recognizerId 必填' }); }

    // ★2026-11-14：`/constitution` 的 items 带的是**业务 objectId**（如 `obj_极阴媚骨_…`）而非 Mongo `_id`，
    //   玩法面「端详」只能拿到 objectId ⇒ 此处先按 `_id` 找（非法 ObjectId 字符串会 cast 报错，故 try 包住），
    //   未命中再按 `objectId` 回退。既有"按 _id 调用"的调用方行为不变。
    let object = null;
    try { object = await getObjectModel().findOne({ _id: req.params.id, gameId }); } catch (_) { object = null; }
    if (!object) object = await getObjectModel().findOne({ objectId: String(req.params.id), ...(gameId ? { gameId } : {}) });
    if (!object) { probe(`物=${req.params.id} 认出者=${recognizerId} 结果=拒绝 原因=物不存在`); return res.status(404).json({ success: false, message: '应物未找到' }); }

    const ObjectRecognitionService = require('../services/objectRecognitionService');
    const out = await ObjectRecognitionService.recognizeObject({
      gameId, saveId, objectId: object.objectId, recognizerId: String(recognizerId),
      isTestTool: !!(req.body && req.body.testTool)
    });
    probe(`物=${object.objectId} 认出者=${recognizerId} 结果=${out.created ? '新认' : (out.existing ? '幂等' : '未落')} 珠=${out.beadId ? '落' : '空'} 工具=${req.body && req.body.testTool ? '测试' : '接口'} 原因=${out.reason || '-'}`);
    if (out.reason === 'recognizer_not_found') {
      return res.status(400).json({ success: false, message: 'recognizerId 非角色' });
    }
    if (out.reason && !out.existing && out.reason !== 'missing_params') {
      return res.status(500).json({ success: false, message: out.reason });
    }
    Logger.info(`[Objects] 认出: ${object.objectId} by ${recognizerId} (${out.created ? '新认' : '幂等'})`);
    res.json({ success: true, data: out });
  } catch (error) {
    Logger.error('[Objects] 认出失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

/** GET /api/objects/:id/ownership-history - 查询归属变更历史 */
router.get('/:id/ownership-history', async (req, res) => {
  try {
    const { saveId, gameId } = req.query;
    if (!gameId) return res.status(400).json({ success: false, message: 'gameId 必填' });
    if (!saveId) {
      return res.status(400).json({ success: false, message: 'saveId 必填' });
    }

    const object = await getObjectModel().findOne({ _id: req.params.id, gameId });
    if (!object) return res.status(404).json({ success: false, message: '应物未找到' });

    const SaveStateService = require('../services/saveStateService');
    const instance = await SaveStateService.getObjectInstance(saveId, object.objectId);
    const history = instance?.ownershipHistory || [];

    res.json({ success: true, data: history, count: history.length });
  } catch (error) {
    Logger.error('[Objects] 查询归属历史失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

// ─── 映照历史（ChronicleV2） ───

/** GET /api/objects/:id/reflections */
router.get('/:id/reflections', async (req, res) => {
  try {
    const saveId = req.query.saveId || req.user?.currentSaveId;
    const { gameId } = req.query;
    if (!gameId) return res.status(400).json({ success: false, message: 'gameId 必填' });
    if (!saveId) return res.status(400).json({ success: false, message: '缺少 saveId 参数' });

    const object = await getObjectModel().findOne({ _id: req.params.id, gameId });
    if (!object) return res.status(404).json({ success: false, message: '应物未找到' });

    if (!chronicleQueryEngineV2) {
      Logger.warn('[Objects] chronicleQueryEngineV2 不可用');
      return res.json({ success: true, data: [], count: 0, object: { id: object._id, name: object.name }, _note: 'chronicleQueryEngineV2 未加载' });
    }

    const queryParams = { ownerType: 'object', ownerId: object.objectId || req.params.id, saveId };
    if (req.query.layer) queryParams.layer = parseInt(req.query.layer, 10);
    const tb = parseTimeRange(req.query.timeRange);
    if (tb) queryParams.timeBoundary = tb;

    let reflections = [];
    try {
      if (typeof chronicleQueryEngineV2.queryByLayer === 'function') {
        reflections = await chronicleQueryEngineV2.queryByLayer(queryParams);
      } else if (typeof chronicleQueryEngineV2.queryContext === 'function') {
        const r = await chronicleQueryEngineV2.queryContext(queryParams);
        reflections = r?.records || r || [];
      }
    } catch (qe) { Logger.warn('[Objects] reflection 查询降级:', qe.message); }

    res.json({ success: true, data: reflections, count: Array.isArray(reflections) ? reflections.length : 0, object: { id: object._id, name: object.name, objectId: object.objectId } });
  } catch (error) {
    Logger.error('[Objects] 映照历史失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

// ─── 场域查询处理器（供 server.js 注册到 /api/scenes/:sceneId/objects） ───

/** GET /api/scenes/:sceneId/objects */
async function sceneObjectsHandler(req, res) {
  try {
    const { sceneId } = req.params;
    const { gameId } = req.query;
    if (!gameId) return res.status(400).json({ success: false, message: 'gameId 必填' });
    const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
    const sort = req.query.sort === 'sceneOrder' ? { createdAt: 1 } : { createdAt: -1 };
    const objects = await getObjectModel().find({ gameId, isVisible: true, currentSceneId: sceneId }).sort(sort).limit(limit);
    Logger.info(`[Objects] 场域: sceneId=${sceneId}, count=${objects.length}`);
    res.json({ success: true, data: objects, count: objects.length, sceneId });
  } catch (error) {
    Logger.error('[Objects] 场域查询失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
}

module.exports = router;
module.exports.sceneObjectsHandler = sceneObjectsHandler;

// ★Y-5e：仅供锚测试（判据唯一实现·测试直调真函数·不复制逻辑）
module.exports._normalizeBearerEntry = _normalizeBearerEntry;
module.exports._checkBearerTimeRange = _checkBearerTimeRange;
module.exports._normalizeFameScope = _normalizeFameScope;

