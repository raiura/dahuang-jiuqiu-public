const express = require('express');
const router = express.Router();
const { UserCharacter, Faction, UserSave } = require('../models');
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');
// ★TD-BEADGUARD P2·B1/B2：出生年守**唯一一处**（derive-bazi 是「缺失→第1年」的第二个来源·同调此守）
const { checkBirthYear, checkBirthTimeCastError } = require('../services/birthTimeGuard');
const { enrichUserCharacterFiveElements } = require('../services/playerFiveElementsDisplay');

const { validateBody } = require('../middleware/validator');
const { userCharacterSchemas } = require('../validators');

/**
 * PC-1（TD-PLAYERCHAR-PC1）埋点辅助：势力名解析（**用名非ID**·失败静默——埋点不是业务）
 * @param {String|null} factionId
 * @returns {Promise<String>} 势力名 | '散修'（无势力）| '无'（ID 解析不出名）
 */
async function resolveFactionNameForProbe(factionId) {
  if (!factionId) return '散修';
  try {
    const f = await Faction.findById(factionId).select('name').lean();
    return (f && f.name) || '无';
  } catch (_) {
    return '无';
  }
}

/**
 * PC-7（TD-PLAYERCHAR-PC7）埋点辅助：core 非空字段计数（**仅计数·不落值**·失败静默——埋点不是业务）
 * @param {Object|undefined} core - UserCharacter.core（Mongoose 单嵌套子文档）
 * @returns {Number} 非空子键数
 */
function countNonEmptyCoreFields(core) {
  if (!core) return 0;
  try {
    const obj = typeof core.toObject === 'function' ? core.toObject() : core;
    return Object.keys(obj).filter((k) => {
      const v = obj[k];
      return v !== undefined && v !== null && String(v).trim() !== '';
    }).length;
  } catch (_) {
    return 0;
  }
}

/**
 * 获取当前用户的所有角色
 * GET /api/user-characters
 */
router.get('/', async (req, res) => {
  try {
    const userId = req.userId; // 从认证中间件获取
    
    Logger.info('[UserCharacter API] GET / - userId:', userId);
    
    const characters = await UserCharacter.find({ userId });
    
    Logger.info('[UserCharacter API] 查询结果: 共', characters.length, '个角色');
    if (characters.length > 0) {
      Logger.info('[UserCharacter API] 角色详情:', characters.map(c => ({_id: c._id, name: c.name, userId: c.userId})));
    }
    
    ResponseUtil.success(res, characters.map(enrichUserCharacterFiveElements));
  } catch (error) {
    Logger.error('获取用户角色失败:', error);
    ResponseUtil.error(res, '获取角色列表失败', 500);
  }
});

/**
 * 获取当前激活的角色
 * GET /api/user-characters/active
 */
router.get('/active', async (req, res) => {
  try {
    const userId = req.userId;
    
    const all = await UserCharacter.find({ userId });
    let character = all.find(c => c.isActive) || all[0];
    
    if (!character) {
      return ResponseUtil.error(res, '尚未创建角色', 404);
    }
    
    ResponseUtil.success(res, enrichUserCharacterFiveElements(character));
  } catch (error) {
    Logger.error('获取激活角色失败:', error);
    ResponseUtil.error(res, '获取角色失败', 500);
  }
});

/**
 * BUG-2026-0720-V1-LEGACY-POLLUTION: buildCoreFromV1 已移除
 * 原函数从 V1 顶层字段（appearance/personality/background/goal/items/abilities）构建 core 对象
 * 移除原因：UserCharacter Schema 已移除 V1 顶层字段，与世界角色设计对齐
 * 回归监控：如前端旧组件仍只传 V1 字段，core 将为默认空值；需前端显式提交 core 子对象
 */

/**
 * 创建新角色
 * POST /api/user-characters
 */
router.post('/', validateBody(userCharacterSchemas.createUserCharacter), async (req, res) => {
  try {
    const userId = req.userId;
    Logger.info('[UserCharacter API] POST / - userId:', userId);
    Logger.info('[UserCharacter API] 请求体:', JSON.stringify(req.body).substring(0, 200));
    
    const {
      name,
      title,
      gender,
      age,
      race,
      origin,
      location,
      cultivation,
      spiritRoot,
      cultivationMethod,
      // BUG-2026-0720-V1-LEGACY-POLLUTION: V1 顶层字段（appearance/personality/background/goal/items/abilities/relationships）已移除
      // 前端不再提交这些字段；如提交也会被 Mongoose strict 模式过滤
      avatar,
      color,
      prompt,
      // PC-1（TD-PLAYERCHAR-PC1·判例③"白名单重建器是字段杀手高发区"）：势力身份三字段
      factionId,
      factionRole,
      factionTitle,
      // ★2026-11-17（雷裁·甲-1 派生索引）：relationshipTags 直写字段**退役**
      //   （Joi 不再收·开场关系只经潜龙珠关系珠派生·M4 写序·防双写分叉）——此处不再解构它。
      // V3 字段支持
      core,
      congenital,
      observationProtocol,
      mingPan
    } = req.body;
    
    // 验证必填项
    if (!name) {
      return ResponseUtil.error(res, '角色名称不能为空', 400);
    }
    
    // ★UC-ISO P1 第2批（isActive 编辑副作用退役）：新建不再 updateMany 顶掉同账号其他角色的 isActive 标记；
    //   isActive 仅为模板库标签（开档/对话/落珠自 P0 起均按档读快照，不读本字段）。显式切换请走 POST /:id/activate。
    
    const createData = {
      userId,
      name,
      title,
      gender,
      age,
      race,
      origin,
      location,
      cultivation,
      spiritRoot,
      cultivationMethod,
      // BUG-2026-0720-V1-LEGACY-POLLUTION: V1 顶层字段已从 createData 移除（原 appearance/personality/background/goal/items/abilities/relationships）
      avatar,
      color: color || '#4CAF50',
      prompt,
      isActive: req.body.isActive !== undefined ? req.body.isActive : false
    };

    // PC-1：势力身份三字段透传（未提交则不写·Schema 默认值兜底：factionId=null/factionTitle=''）
    if (factionId !== undefined) createData.factionId = factionId;
    if (factionRole !== undefined) createData.factionRole = factionRole;
    if (factionTitle !== undefined) createData.factionTitle = factionTitle;

    // ★2026-11-17（雷裁·甲-1 派生索引）：关系网直写退役——不再从客户端 payload 收 relationshipTags
    //   （开场关系只经潜龙珠关系珠派生·M4 写序）。
    // 合并 V3 字段：core 必须由前端显式提交（原 buildCoreFromV1 回退已移除）
    if (core) createData.core = core;
    if (congenital) createData.congenital = congenital;
    if (observationProtocol) createData.observationProtocol = observationProtocol;
    if (mingPan) createData.mingPan = mingPan;
    
    const character = await UserCharacter.create(createData);

    // ── PC-1：玩家-势力落档（生产针·编辑器建档写口·用名非ID·静默·条件针）──
    if (createData.factionId !== undefined || createData.factionRole !== undefined || createData.factionTitle !== undefined) {
      try {
        const factionName = await resolveFactionNameForProbe(character.factionId);
        probe('玩家-势力落档', `玩家=${character.name || '未命名'} 势力=${factionName} 称号=${character.factionTitle || '无'}`);
      } catch (_) { /* 埋点静默 */ }
    }

    // ── PC-3：玩家-关系落档（生产针·建档写口·用名非ID·静默·条件针）──
    await require('../services/playerRelationService').probeArchive({
      playerName: character.name, relationshipTags: character.relationshipTags
    });

    // ── PC-7：玩家-建档（生产针·建档写口·用名非ID·静默·**事件针=无条件打**）──
    // 与 PC-1/PC-3 的**条件针**（"无态不记"）语义不同：**建档本身是事件**，不是状态，
    // 故不填 age / 无 core 仍须打针（否则"空态建档"这一类盲区永远看不见）。
    // 判例「接线了 ≠ 接在生产链上」的镜像：针要打在**真写口命中处**（UserCharacter.create 之后）。
    try {
      const factionName = await resolveFactionNameForProbe(character.factionId);
      probe('玩家-建档', `玩家=${character.name || '未命名'} 来源=建档 `
        + `age=${character.age ? character.age : '未填'} 设定=${countNonEmptyCoreFields(character.core)} `
        + `关系数=${Array.isArray(character.relationshipTags) ? character.relationshipTags.length : 0} `
        + `势力=${factionName}`);
    } catch (_) { /* 埋点静默 */ }

    Logger.info(`用户 ${userId} 创建了新角色: ${name}, _id: ${character._id}`);
    ResponseUtil.success(res, enrichUserCharacterFiveElements(character), '角色创建成功', 201);
  } catch (error) {
    // ── ★TD-PLAYERGUARD P2-7.6（2026-09-11 小地道·P3 `BY-4`）：转型失败 ⇒ **400 而非 500** ────────
    //   与写口 #1（`routes/characterCard.js` catch）**同一处翻译器**（判例⑲「不许按来源打补丁」）：
    //   P3 实测本写口送 `mingPan.birthTime = "x"` / `{year:'abc'}` 亦为 **HTTP 500**（未建档）。
    //   判据面**逐字限定**为「`mingPan.birthTime*` 上的 mongoose `CastError`」⇒ 其它异常一律 500。
    //   ★**不含** `checkBirthYear`：不判年下限（红线 1）。
    const castErr = checkBirthTimeCastError(error);
    if (castErr) {
      Logger.warn('[UserCharacters API] mingPan.birthTime 转型失败 ⇒ 400:', castErr);
      return ResponseUtil.error(res, castErr, 400);
    }
    Logger.error('创建角色失败:', error);
    ResponseUtil.error(res, '创建角色失败: ' + error.message, 500);
  }
});

/**
 * 生成角色Prompt（不保存）
 * POST /api/user-characters/preview
 */
router.post('/preview', async (req, res) => {
  try {
    // 创建临时角色对象用于生成Prompt
    const tempCharacter = new UserCharacter(req.body);
    const prompt = tempCharacter.generatePrompt();
    
    ResponseUtil.success(res, { prompt });
  } catch (error) {
    Logger.error('预览角色Prompt失败:', error);
    ResponseUtil.error(res, '生成预览失败', 500);
  }
});

/**
 * 获取本角色卡模板可同步的目标存档列表（UC-ISO P1 第2批 · 只读 · 按档隔离）
 * GET /api/user-characters/:id/save-sync-targets
 *
 * 只列当前登录用户未软删存档，并标明该档已选定的扮演角色：
 *   sameCharacter=true  ⇔ 档内 data.userCharacter.characterId 非空且等于本 UC _id；
 *   sameCharacter=false ⇒ 非同角色档或尚未绑角色的中性/空指针档（前端置灰锁定，防串档/防盲改绑）。
 * 纯只读、零写库；不返回 acquiredObservation 等档内演化体。
 */
router.get('/:id/save-sync-targets', async (req, res) => {
  try {
    const userId = req.userId;
    const uc = await UserCharacter.findOne({ _id: req.params.id, userId }).select('_id name').lean();
    if (!uc) {
      return ResponseUtil.error(res, '角色不存在', 404);
    }
    const saves = await UserSave.find({ userId, isDeleted: { $ne: true } })
      .select('name gameId data.userCharacter.characterId data.userCharacter.name updatedAt')
      .lean();
    const list = Array.isArray(saves) ? saves.slice() : [];
    list.sort((a, b) => {
      const ta = a && a.updatedAt ? (new Date(a.updatedAt).getTime() || 0) : 0;
      const tb = b && b.updatedAt ? (new Date(b.updatedAt).getTime() || 0) : 0;
      return tb - ta;
    });
    const selfId = String(uc._id);
    const targets = list.slice(0, 200).map((s) => {
      const ucInSave = (s && s.data && s.data.userCharacter) || {};
      const playerCharacterId = ucInSave.characterId ? String(ucInSave.characterId) : '';
      return {
        saveId: String(s._id),
        name: s.name || '未命名存档',
        gameId: s.gameId || '',
        playerCharacterId,
        playerName: ucInSave.name || '',
        sameCharacter: Boolean(playerCharacterId) && playerCharacterId === selfId,
        updatedAt: s.updatedAt || null
      };
    });
    return ResponseUtil.success(res, { characterId: selfId, characterName: uc.name || '', targets });
  } catch (error) {
    Logger.error('获取角色同步目标存档列表失败:', error);
    return ResponseUtil.error(res, '获取同步目标存档列表失败: ' + error.message, 500);
  }
});

/**
 * 获取单个角色详情
 * GET /api/user-characters/:id
 */
router.get('/:id', async (req, res) => {
  try {
    const userId = req.userId;
    const character = await UserCharacter.findOne({ 
      _id: req.params.id, 
      userId 
    });
    
    if (!character) {
      return ResponseUtil.error(res, '角色不存在', 404);
    }
    
    ResponseUtil.success(res, enrichUserCharacterFiveElements(character));
  } catch (error) {
    Logger.error('获取角色详情失败:', error);
    ResponseUtil.error(res, '获取角色详情失败', 500);
  }
});

/**
 * 更新角色
 * PUT /api/user-characters/:id
 */
router.put('/:id', validateBody(userCharacterSchemas.updateUserCharacter), async (req, res) => {
  try {
    const userId = req.userId;
    
    // ★UC-ISO P1 第2批（isActive 编辑副作用退役）：编辑角色不再连带 updateMany 关闭其他角色标记；body 若带 isActive 只写自身。
    
    const updateData = { ...req.body, updatedAt: new Date() };
    // BUG-2026-0720-V1-LEGACY-POLLUTION: V1→core 自动迁移逻辑已移除（原 buildCoreFromV1）
    // 回归监控：如前端旧组件只传 V1 字段而未传 core，core 不会被覆盖；需前端显式提交 core 子对象

    // ── ★TD-PLAYERGUARD P2-5（2026-09-11 小地道）：玩家侧命盘把门（**写口 #4**·施工令 §0.4 N6「6 条收口」）──
    //   本路走 `findOneAndUpdate` ⇒ **Mongoose 的文档 pre('save') 钩子不跑**（`updateOne` 族中间件默认不触发）
    //   ⇒ `models/userCharacter.js` 的把门在此**结构性失效**（P0 B2「甲案之劣①」原文）。
    //   而 P0 B1 实测本路**能落伪造 `{stepYears:8888, 年柱=假假}`**（`updateData = {...req.body}`·
    //   Joi `stripUnknown` 已放行 `mingPan`）⇒ 必须在 service 层显式把门，否则 N6「6 条收口」留一个洞。
    //   ★realm/gender/名 可能在本次 PUT 中**未提交** ⇒ 必须回落到库内现值：否则把门会拿 `undefined`
    //     去算步长 ⇒ **恒 100** ⇒ 归一化静默失效（P0 A5-b 点名的"最可能翻车的一行"）。
    //   ★`applyUserMingPanAuthority` 的"键级原地写"直接落在 `updateData.mingPan` 这个对象上
    //     （`holder.mingPan === updateData.mingPan` 同一引用）⇒ 无需回写。
    //   ★绝不 400：本模块**不含** `checkBirthYear`（施工令 §二.3 红线 1）。
    if (updateData.mingPan) {
      try {
        const cur = await UserCharacter.findOne({ _id: req.params.id, userId })
          .select('name cultivation gender').lean();
        const holder = {
          name: updateData.name !== undefined ? updateData.name : (cur && cur.name),
          cultivation: updateData.cultivation !== undefined ? updateData.cultivation : (cur && cur.cultivation),
          gender: updateData.gender !== undefined ? updateData.gender : (cur && cur.gender),
          mingPan: updateData.mingPan
        };
        require('../services/userMingPanGuard')
          .applyUserMingPanAuthority(holder, { where: '角色编辑(findOneAndUpdate)' });
      } catch (guardErr) {
        // 把门失败**不得**阻断编辑写路（埋点/把门不是业务）
        Logger.warn('[UserCharacters API] 命盘把门失败:', guardErr.message);
      }
    }

    // ★TD-INTELSPREAD-F4（名册档内联动·雷 2026-11-23 批准）：取旧势力（prev）——
    //   玩家角色 factionId 变化 ⇒ 名册自动沉淀（join/leave·personType='playerCharacter'）。
    let prevFactionId = null;
    if (req.body.factionId !== undefined) {
      try {
        const prev = await UserCharacter.findOne({ _id: req.params.id, userId }).select('factionId').lean();
        prevFactionId = prev?.factionId ? String(prev.factionId) : null;
      } catch (_) { prevFactionId = null; }
    }

    const character = await UserCharacter.findOneAndUpdate(
      { _id: req.params.id, userId },
      updateData,
      { new: true, runValidators: true }
    );
    
    if (!character) {
      return ResponseUtil.error(res, '角色不存在', 404);
    }

    // ── PC-1：玩家-势力落档（生产针·编辑器编辑写口·用名非ID·静默·条件针）──
    // 注：本路由 updateData 为 {...req.body} 直透（无字段白名单），但上游 Joi updateUserCharacter
    // 以 stripUnknown:true 过滤——三字段须在 validators/index.js 同步声明，否则此处永远收不到（判例③）。
    if (req.body.factionId !== undefined || req.body.factionRole !== undefined || req.body.factionTitle !== undefined) {
      try {
        const factionName = await resolveFactionNameForProbe(character.factionId);
        probe('玩家-势力落档', `玩家=${character.name || '未命名'} 势力=${factionName} 称号=${character.factionTitle || '无'}`);
      } catch (_) { /* 埋点静默 */ }
    }

    // ── PC-3：玩家-关系落档（生产针·编辑器编辑写口·用名非ID·静默·条件针）──
    // 同 PC-1 注：updateData 为 {...req.body} 直透，但上游 Joi updateUserCharacter 以 stripUnknown:true
    // 过滤——relationshipTags 须在 validators/index.js 同步声明，否则此处永远收不到（判例③）。
    await require('../services/playerRelationService').probeArchive({
      playerName: character.name, relationshipTags: character.relationshipTags
    });

    // ── ★TD-INTELSPREAD-F4（名册档内联动·雷 2026-11-23 批准）：玩家角色 factionId 变化
    //   ⇒ 名册自动沉淀（join/leave·副作用异步不阻塞·失败只留针·记模板正源（书的面））。
    if (req.body.factionId !== undefined) {
      try {
        const nextFactionId = character.factionId ? String(character.factionId) : null;
        if (String(prevFactionId || '') !== String(nextFactionId || '')) {
          const modelsRef = require('../models');
          const rosterFacts = require('../services/rosterFactsService');
          const jobs = [];
          if (prevFactionId) {
            const pf = await modelsRef.Faction.findById(prevFactionId).select('gameId').lean();
            if (pf) {
              const timeRes = await rosterFacts.resolveRosterTime({ gameId: pf.gameId });
              if (timeRes.ok) {
                jobs.push(rosterFacts.recordRosterEntry({
                  gameId: pf.gameId, factionId: prevFactionId, personId: String(character._id),
                  personType: 'playerCharacter', kind: 'leave', spacetime: timeRes.spacetime, saveId: '__template__', userId
                }));
              } else {
                try { require('../utils/probeLogger').probe('名册-联动', `玩家=${character.name || '未命名'} 记名册=0/1 因=${timeRes.reason} 档=__template__`); } catch (_) { /* 静默 */ }
              }
            }
          }
          if (nextFactionId) {
            const nf = await modelsRef.Faction.findById(nextFactionId).select('gameId').lean();
            if (nf) {
              const timeRes = await rosterFacts.resolveRosterTime({ gameId: nf.gameId });
              if (timeRes.ok) {
                jobs.push(rosterFacts.recordRosterEntry({
                  gameId: nf.gameId, factionId: nextFactionId, personId: String(character._id),
                  personType: 'playerCharacter', kind: 'join', spacetime: timeRes.spacetime, saveId: '__template__', userId
                }));
              } else {
                try { require('../utils/probeLogger').probe('名册-联动', `玩家=${character.name || '未命名'} 记名册=0/1 因=${timeRes.reason} 档=__template__`); } catch (_) { /* 静默 */ }
              }
            }
          }
          const results = await Promise.allSettled(jobs);
          const okCount = results.filter(r => r.status === 'fulfilled' && r.value && r.value.ok).length;
          try {
            const { probe } = require('../utils/probeLogger');
            probe('名册-联动', `玩家=${character.name || '未命名'} ${prevFactionId || '散修'}→${nextFactionId || '散修'} 记名册=${okCount}/${jobs.length} 档=__template__`);
          } catch (_) { /* 埋点静默 */ }
        }
      } catch (rosterErr) {
        Logger.warn('[UserCharacters API] 名册联动失败（不阻塞编辑写路）:', rosterErr.message);
      }
    }

    Logger.info(`用户 ${userId} 更新了角色: ${character.name}`);
    ResponseUtil.success(res, enrichUserCharacterFiveElements(character), '角色更新成功');
  } catch (error) {
    Logger.error('更新角色失败:', error);
    ResponseUtil.error(res, '更新角色失败: ' + error.message, 500);
  }
});

/**
 * 删除角色
 * DELETE /api/user-characters/:id
 */
router.delete('/:id', async (req, res) => {
  try {
    const userId = req.userId;
    
    const character = await UserCharacter.findOneAndDelete({
      _id: req.params.id,
      userId
    });
    
    if (!character) {
      return ResponseUtil.error(res, '角色不存在', 404);
    }
    
    Logger.info(`用户 ${userId} 删除了角色: ${character.name}`);
    ResponseUtil.success(res, null, '角色删除成功');
  } catch (error) {
    Logger.error('删除角色失败:', error);
    ResponseUtil.error(res, '删除角色失败', 500);
  }
});

/**
 * 设置激活角色
 * POST /api/user-characters/:id/activate
 */
router.post('/:id/activate', async (req, res) => {
  try {
    const userId = req.userId;
    
    // 先将所有角色设为非激活
    await UserCharacter.updateMany(
      { userId },
      { isActive: false }
    );
    
    // 设置指定角色为激活
    const character = await UserCharacter.findOneAndUpdate(
      { _id: req.params.id, userId },
      { isActive: true, updatedAt: new Date() },
      { new: true }
    );
    
    if (!character) {
      return ResponseUtil.error(res, '角色不存在', 404);
    }
    
    ResponseUtil.success(res, enrichUserCharacterFiveElements(character), '已切换至该角色');
  } catch (error) {
    Logger.error('激活角色失败:', error);
    ResponseUtil.error(res, '激活角色失败', 500);
  }
});

/**
 * 获取角色Prompt（用于AI对话）
 * GET /api/user-characters/:id/prompt
 */
router.get('/:id/prompt', async (req, res) => {
  try {
    const userId = req.userId;
    const character = await UserCharacter.findOne({
      _id: req.params.id,
      userId
    });
    
    if (!character) {
      return ResponseUtil.error(res, '角色不存在', 404);
    }
    
    // 增加使用次数
    character.usageCount += 1;
    await character.save();
    
    const prompt = character.generatePrompt();
    ResponseUtil.success(res, { prompt, character: enrichUserCharacterFiveElements(character) });
  } catch (error) {
    Logger.error('获取角色Prompt失败:', error);
    ResponseUtil.error(res, '获取角色设定失败', 500);
  }
});

/**
 * 为已有角色推导/重新推导卦象（占位接口）
 * POST /api/user-characters/:id/derive-hexagram
 *
 * 当前Phase: 仅接受参数，保存到 congenital，返回"待Phase B实现推导"
 * Phase B时: 调用 hexagramDeriver + nayiaEngine 完成完整推导
 */
router.post('/:id/derive-hexagram', async (req, res) => {
  try {
    const userId = req.userId;
    const { upperTrigram, lowerTrigram } = req.body;

    const character = await UserCharacter.findOne({
      _id: req.params.id,
      userId
    });

    if (!character) {
      return ResponseUtil.error(res, '角色不存在', 404);
    }

    // 占位：保存传入的卦象参数（Phase B 时调用引擎完成推导）
    if (upperTrigram || lowerTrigram) {
      character.congenital = character.congenital || {};
      character.congenital.hexagram = character.congenital.hexagram || {};
      if (upperTrigram) character.congenital.hexagram.upperTrigram = upperTrigram;
      if (lowerTrigram) character.congenital.hexagram.lowerTrigram = lowerTrigram;
      character._needsHexagramDerivation = true;
      await character.save();
    }

    ResponseUtil.success(res, {
      characterId: character._id,
      congenital: character.congenital?.hexagram,
      status: 'placeholder',
      message: '卦象参数已保存，待 Phase B 调用 hexagramDeriver + nayiaEngine 完成完整推导',
      _needsHexagramDerivation: character._needsHexagramDerivation
    });
  } catch (error) {
    Logger.error('推导卦象失败:', error);
    ResponseUtil.error(res, '推导卦象失败: ' + error.message, 500);
  }
});

/**
 * 为已有角色按 birthTime 重排八字命盘
 * POST /api/user-characters/:id/derive-bazi
 *
 * 真排盘链保持唯一：character.save() → UserCharacter.pre-save → userMingPanGuard
 * → baziEngine.deriveMingPan。本路由只在写前复用同一引擎校验输入，并在写后核对完整盘；
 * 不扩成完整 mingPan 响应，不改 Schema/档内同步语义。
 */
router.post('/:id/derive-bazi', async (req, res) => {
  try {
    const userId = req.userId;
    const { birthTime } = req.body;

    const character = await UserCharacter.findOne({
      _id: req.params.id,
      userId
    });

    if (!character) {
      return ResponseUtil.error(res, '角色不存在', 404);
    }

    if (!birthTime || typeof birthTime !== 'object' || Array.isArray(birthTime)) {
      return ResponseUtil.error(res, 'birthTime 必填且应为对象 { year, month, day, hour }', 400);
    }
    // 年下限沿用唯一写口守；其余字段不许再用 || 1 / || 0 把“缺失”伪装成作者输入。
    const b2Err = checkBirthYear(birthTime);
    if (b2Err) {
      return ResponseUtil.error(res, b2Err, 400);
    }
    const requiredFields = ['year', 'month', 'day', 'hour'];
    const missingFields = requiredFields.filter((key) =>
      !Object.prototype.hasOwnProperty.call(birthTime, key)
      || birthTime[key] === null
      || (typeof birthTime[key] === 'string' && birthTime[key].trim() === '')
    );
    if (missingFields.length) {
      return ResponseUtil.error(res, `birthTime 缺少必填字段：${missingFields.join(', ')}（hour=0 合法，但须显式提供）`, 400);
    }
    const invalidTypes = requiredFields.filter((key) => !['number', 'string'].includes(typeof birthTime[key]));
    if (invalidTypes.length) {
      return ResponseUtil.error(res, `birthTime 字段须为数字或数字字符串：${invalidTypes.join(', ')}`, 400);
    }

    // 写前用唯一引擎验证完整输入；失败在任何字段突变/ save 之前 400，避免失败空盘覆盖好盘。
    const baziEngine = require('../services/baziEngine');
    // 引擎的 normalizeBirthTime 会把数值 0 经 || 1 归一；因此必须在调用前对原始输入判界。
    // hour 的合法域含 0；year 下限仍由上方 checkBirthYear 唯一判定，这里只复用引擎上限。
    const rawRanges = { year: [1, baziEngine.MAX_VALID_BIRTH_YEAR], month: [1, 12], day: [1, 30], hour: [0, 11] };
    const invalidRanges = requiredFields.filter((key) => {
      const value = Number(birthTime[key]);
      const [min, max] = rawRanges[key];
      return !Number.isFinite(value) || !Number.isInteger(value) || value < min || value > max;
    });
    if (invalidRanges.length) {
      return ResponseUtil.error(res, `birthTime 字段须为整数且在合法范围：${invalidRanges.join(', ')}`, 400);
    }
    const { readRealm } = require('../services/userMingPanGuard');
    const realm = readRealm(character.cultivation);
    const candidate = baziEngine.deriveMingPan(
      birthTime, character.gender, baziEngine.getStepYearsByRealm(realm), realm
    );
    if (candidate.error || !candidate.bazi) {
      return ResponseUtil.error(res, `birthTime 字段值无效：${candidate.error || '排盘失败'}`, 400);
    }

    character.mingPan = character.mingPan || {};
    character.mingPan.birthTime = {
      year: Number(birthTime.year),
      month: Number(birthTime.month),
      day: Number(birthTime.day),
      hour: Number(birthTime.hour)
    };
    // 历史兼容边界：该布尔在其它写口也只置 true；本批不退役、不借回包伪造“已清除”。
    character._needsBaziDerivation = true;
    await character.save();

    const actual = character.mingPan || {};
    const hasFourPillars = ['year', 'month', 'day', 'hour'].every((key) =>
      actual.bazi?.[key]?.gan && actual.bazi?.[key]?.zhi
    );
    if (!hasFourPillars || !actual.mingGong || !actual.shenGong || actual.daXian?.length !== 12) {
      return ResponseUtil.error(res, '排盘保存后校验失败：pre-save 未生成完整命盘', 500);
    }

    ResponseUtil.success(res, {
      characterId: character._id,
      birthTime: character.mingPan?.birthTime,
      status: 'derived',
      message: '出生时间已保存，八字命盘已完成排盘（_needsBaziDerivation 为兼容保留的历史置位）',
      _needsBaziDerivation: character._needsBaziDerivation
    });
  } catch (error) {
    const castErr = checkBirthTimeCastError(error);
    if (castErr) {
      Logger.warn('[UserCharacters API] derive-bazi birthTime 转型失败 ⇒ 400:', castErr);
      return ResponseUtil.error(res, castErr, 400);
    }
    Logger.error('排八字失败:', error);
    ResponseUtil.error(res, '排八字失败: ' + error.message, 500);
  }
});

module.exports = router;
