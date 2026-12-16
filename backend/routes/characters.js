/**
 * 角色管理路由 - Character Card V2.0
 * 统一使用V2格式，完全替代V1
 */

const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const { escapeRegExp } = require('../utils/string');
const ResponseUtil = require('../utils/response');
// ★★TD-20261017-GUARD2 · A 族第 3 例（机械眼 A 抓出）：本文件 2 处 `Logger.` **却从未 require**
//   ⇒ ★`:1065` 在 `if (hourOutOfRange)` 里、★**无 try/catch** ⇒ hour 越界时抛 `ReferenceError` 直达路由层；
//   ★`:234` 虽被内层 try 捕获，但会把"势力同步告警"吞成"同步失败"（★语义错）。
//   ★更刺眼：`:1060` 注释自称「★失败必须响亮（雷定音「静默降级禁止」）」—— ★**它却因少这一行永远不响亮**。
//   ★修法照 `routes/scenes.js:5` 同形：只补 require，★**不动任何调用点**（两处语义保持）。
const Logger = require('../utils/logger');
const ObservatoryNpcService = require('../services/observatoryNpcService');
const SceneNameResolver = require('../services/sceneNameResolver');
const ScheduleTemplateService = require('../services/scheduleTemplateService');
const { getEffectiveHexagram } = require('../services/dialoguePromptBuilder');
const normalizeCharacterData = require('../utils/normalizeCharacterData');
// ★TD-BEADGUARD P2·B1（判例㉑ 口径收敛）：出生年守抽到**唯一一处**（原 POST/PUT 各写一遍。
//   玩家侧 routes/characterCard.js 亦调本模块 ⇒ 「按来源打补丁」的口子被结构性堵死）
const { checkBirthYear } = require('../services/birthTimeGuard');
// M-1（TD-20260918-BATCHM·2026-09-18）：NPC 侧封闭境界枚举（原 `models/character.js:400` 基座内联→`NPC_REALM_ENUM`）
//   已移出共享 sub-schema（基座 realm 是**玩家壳自由文本**）⇒ 校验**落到本 NPC 写口**（判例㉑ 单一枚举源）。
const { NPC_REALM_ENUM } = require('../models/schemas/cultivation');

const { validateBody } = require('../middleware/validator');
const { characterSchemas } = require('../validators');

const checkMongoDB = (req, res, next) => {
  next();
};

// 获取Character模型
const getCharacterModel = () => {
  try {
    return mongoose.model('Character');
  } catch (e) {
    return require('../models/character');
  }
};

// TD-FACTION-P2-3：Faction 模型获取（删除角色时清理势力 memberIds/首领位）
const getFactionModel = () => {
  try {
    return mongoose.model('Faction');
  } catch (e) {
    return require('../models/faction');
  }
};

/**
 * 深度合并对象。用于 PUT /api/characters/:id 增量更新，避免嵌套字段被覆盖。
 * @param {Object} target - 基础对象（数据库现有值）
 * @param {Object} source - 更新对象（请求体）
 * @returns {Object} 合并后的新对象
 */
function deepMerge(target, source) {
  if (!target || typeof target !== 'object') target = {};
  if (!source || typeof source !== 'object') return target;
  const result = { ...target };
  for (const key of Object.keys(source)) {
    if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key])) {
      result[key] = deepMerge(result[key] || {}, source[key]);
    } else {
      result[key] = source[key];
    }
  }
  return result;
}

/**
 * 解析角色标识（_id / characterId 双字段兼容）
 *
 * 背景：Character 模型存在 _id（Mongoose 主键）与 characterId（业务标识）双字段。
 *       2026-05-30 的 schema 清理后，characterId 与 _id 解耦，用于外部系统映射。
 *       观测台珠子里存储的参与者/角色锚点通常是 characterId（业务标识），
 *       而编辑器/旧接口习惯使用 _id。为避免路由层反复处理两套标识，
 *       统一在此函数内 fallback：先按 _id 查，失败再按 characterId 查。
 *
 * @param {Model} Character - Character mongoose 模型
 * @param {String} id - 传入的角色标识（可能是 _id 或 characterId）
 * @param {String} [gameId] - 游戏ID，用于限定 characterId 查询范围
 * @returns {Document|null} - 角色文档或 null
 */
async function resolveCharacterById(Character, id, gameId) {
  if (!id) return null;

  // 优先按 _id 查询（兼容旧数据与编辑器）
  let character = await Character.findById(id);
  if (character) return character;

  // _id 未命中时，按 characterId（业务标识）兜底查询
  const query = { characterId: id };
  if (gameId) query.gameId = gameId;
  return await Character.findOne(query);
}

/**
 * 补充 congenital.fiveElements（若缺失则基于本命卦推导）
 * @param {Object|MongooseDocument} char - 角色对象或文档
 * @returns {Object}
 */
function enrichFiveElements(char) {
  if (!char) return char;
  const obj = char.toObject ? char.toObject() : char;
  if (obj.congenital && !obj.congenital.fiveElements && typeof char.deriveFiveElements === 'function') {
    const derived = char.deriveFiveElements();
    if (derived) {
      obj.congenital = { ...obj.congenital, fiveElements: derived };
    }
  }
  return obj;
}

// ========== CRUD接口 ==========

/**
 * GET /api/characters
 * 获取角色列表
 */
router.get('/', checkMongoDB, async (req, res) => {
  try {
    const Character = getCharacterModel();
    const { gameId, search, saveId, sceneId } = req.query;

    let query = {};
    if (gameId) query.gameId = gameId;
    if (search) {
      // 限制搜索长度，防止超长字符串攻击
      const searchTerm = search.substring(0, 100);
      const safeRegex = escapeRegExp(searchTerm);

      query.$or = [
        { name: { $regex: safeRegex, $options: 'i' } },
        { 'core.description': { $regex: safeRegex, $options: 'i' } },
        { 'activation.keys': { $in: [new RegExp(safeRegex, 'i')] } }
      ];
    }

    let characters = await Character.find(query).sort({ 'meta.updatedAt': -1 });

    // 如果传入 saveId，合并后天状态
    const Scene = require('../models/scene');
    if (saveId) {
      const SaveStateService = require('../services/saveStateService');
      const PositionAuthority = require('../services/characterPositionAuthority');
      const sceneNameCache = new Map();
      const resolveSceneName = async (loc, gid) => {
        if (!loc) return '';
        const key = `${loc}|${gid || ''}`;
        if (sceneNameCache.has(key)) return sceneNameCache.get(key);
        const nm = (await Scene.findOne({ sceneId: loc, gameId: gid }).lean())?.sceneName || await SceneNameResolver.resolve(gid, loc);
        sceneNameCache.set(key, nm || '');
        return nm || '';
      };
      const { probe } = require('../utils/probeLogger');   // ★M20：D-1 展示针（旧块删除后补回）
      // ★M20 W-3/W-2：主值改调第4套链**批量口**（账A→人锚→日程→Chronicle；1 次 usersaves）
      const resolvedById = new Map();
      if (saveId && characters.length) {
        try {
          const WorldLocationService = require('../services/worldLocationService');
          const gid = gameId || characters[0].gameId;
          const locs = await WorldLocationService.queryLocations(
            characters.map(c => String(c._id)),
            { gameId: gid, saveId, gameTime: null, entityType: 'character' }
          );
          for (const loc of (locs || [])) resolvedById.set(String(loc.entityId), loc);
        } catch (locErr) {
          Logger.warn('[Characters] 第4套链批量位置失败（回落 planned）:', locErr.message);
        }
      }
      // ★M20-P4 修（真机发现）：此前只映射 4 个值，其余一律 'none' ⇒ 而日程层 source 有
      //   creator_lock / special / current_hexagram / relationship / base / default 等 6+ 种
      //   ⇒ 真机出现「有值却报 来源=none」（银蕊 base / 霓裳 同日程 source）。
      //   修法：**日程层的所有 source 一律归 'schedule'**（第4套链除三个特例外，其余都出自日程层）。
      const resolvedLocationSource = (src) => {
        if (src === 'companion_displacement') return 'attach';
        if (src === 'presence') return 'presence';
        if (src === 'chronicle') return 'chronicle';
        // ★★TD-20261106-ACTION-DOMAIN-P4 §二 B-2：**只增 `action` 一格**（行动域已到·P4 B-1 前置层）
        //   ⇒ 与场景面板（P3 读口）同源：她在哪儿由行动域答"已到场景"。
        //   ★不是"日程层"值 —— 若落到下面的兜底会被归成 `schedule`，那是在**指认错误的权威**。
        if (src === 'action') return 'action';
        // ★日程层全覆盖：creator_lock / special / current_hexagram / relationship / base / default …
        return 'schedule';
      };
      characters = await Promise.all(characters.map(async c => {
        const state = await SaveStateService.getCharacterState(saveId, c._id.toString());
        const charObj = enrichFiveElements(c);
        // ★B-0（2026-10-29）+ M9：展示类——**主值=账A 优先（无则计划值）**；账D=计划镜像，**非在场依据**；
        //   在场判定走 presenceLocation/_getPresentCharacters。乙：计划值原样暴露为 plannedLocation（可观测）。
        const plannedLocation = state?.currentLocation || c.runtimeState?.currentLocation || '';
        const resolved = resolvedById.get(String(c._id)) || null;
        const resolvedScene = resolved && resolved.sceneId ? resolved.sceneId : '';
        const currentLocation = resolvedScene || plannedLocation;   // ★M20：第4套链优先，planned 兜底
        const locationSource = resolvedScene ? resolvedLocationSource(resolved.source) : (plannedLocation ? 'schedule' : 'none');
        const currentLocationName = currentLocation ? await resolveSceneName(currentLocation, c.gameId) : '';
        const plannedLocationName = plannedLocation ? await resolveSceneName(plannedLocation, c.gameId) : '';
        // ★M9 探针（只落 D-1；一致静默；不一致 1 条；两者都空必打 来源=none）
        try {
          const leaf = (p) => String(p || '').split('/').filter(Boolean).pop() || '-';
          const charName = c.characterName || c.name || c._id;
          if (resolvedScene && plannedLocation && resolvedScene !== plannedLocation) {
            // ★M20 W-5：判据 resolved vs planned；来源值域 attach/presence/schedule/chronicle/none（汇总针在 service 打）
            const named = (nm, id) => `${nm || '?'}（${leaf(id)}）`;
            probe('位置-展示', `角色=${charName} 实际=${resolvedScene ? named(currentLocationName, resolvedScene) : '-'} 计划=${plannedLocation ? named(plannedLocationName, plannedLocation) : '-'} 一致=false 来源=${locationSource}`);
          } else if (!resolvedScene && !plannedLocation) {
            probe('位置-展示', `角色=${charName} 实际=- 计划=- 一致=- 来源=none`);
          }
        } catch (_) { /* 埋点静默 */ }
        return {
          ...charObj,
          _state: state,
          // 兼容：acquired 字段优先返回存档级变爻（Phase 4：acquiredHexagram 已结构化为 { name, symbol }）
          // TD-YAOCHAIN-P3 关1（2026-08-21）：投影扩展三态——卦名=结果 / 形相=过程 / history=日志
          // 勘误钉死：state 即 getCharacterState 返回的单角色状态对象，houtian 直挂 state 下（勿套 characterStates）
          acquired: {
            currentHexagram: state?.acquiredHexagram?.name || charObj.acquired?.currentHexagram || '',
            symbol: state?.acquiredHexagram?.symbol || charObj.acquired?.symbol || '',
            // 形相层投影（Y-P2 落档后真实数据；旧档空壳走 undefined 兜底，勿构造假值）
            houtian: state?.houtian || undefined
          },
          // 统一暴露 currentLocation：**账A 优先**，否则回退计划值（账E→账D）
          currentLocation,
          currentLocationName,
          // ★M9 乙：计划值可观测（additive；不改既有键）
          plannedLocation,
          plannedLocationName,
          locationSource
        };
      }));
    } else {
      // ★D-2（M9 明确不改·加注记）：无 saveId ⇒ 无 saveData ⇒ **无法算账A**，只能给计划值（账D）。
      characters = await Promise.all(characters.map(async c => {
        const charObj = enrichFiveElements(c);
        // ★B-0（2026-10-29）：展示类——账D=计划镜像（滞后≥1辰），**非在场依据**；在场判定走 presenceLocation/_getPresentCharacters。
        const currentLocation = c.runtimeState?.currentLocation || '';
        const sceneName = currentLocation
          ? (await Scene.findOne({ sceneId: currentLocation, gameId: c.gameId }).lean())?.sceneName || await SceneNameResolver.resolve(c.gameId, currentLocation)
          : '';
        return {
          ...charObj,
          currentLocation,
          currentLocationName: sceneName
        };
      }));
    }

    // 如果传入 sceneId，按当前所在场景过滤
    // 支持精确匹配与层级前缀匹配：sceneId 为 'a/b' 时，'a/b' 和 'a/b/c' 都算在当前场景内
    if (sceneId) {
      characters = characters.filter(c => {
        const loc = c.currentLocation || '';
        return loc === sceneId || loc.startsWith(sceneId + '/');
      });
    }

    res.json({
      success: true,
      data: characters,
      count: characters.length
    });
  } catch (error) {
    console.error('获取角色列表失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * POST /api/characters
 * 创建新角色
 */
router.post('/', checkMongoDB, validateBody(characterSchemas.createCharacter), async (req, res) => {
  try {
    const Character = getCharacterModel();
    const data = req.body;
    
    // 验证必填字段
    if (!data.name) {
      return res.status(400).json({ success: false, message: '角色名称不能为空' });
    }
    // TD-QIANLONG-EMB-6 防御（2026-09-03 雷定音·防 framework 乱跳）：出生年合理性校验（同 PUT）。
    // ★TD-BEADGUARD P2：判据/文案改由**唯一一处** services/birthTimeGuard 提供（本处原为第二份手抄口径）
    const cbtErr = checkBirthYear(data?.mingPan?.birthTime);
    if (cbtErr) {
      return res.status(400).json({ success: false, message: cbtErr });
    }
    
    // 确保符合V2结构
    const characterData = Character.ensureV2Structure(data);
    
    let character = await Character.create(characterData);

    // TD-FACTION-P2-3 修复（2026-09-09 雷抓获·创建带势力不同步）：角色创建时带 factionId →
    // 立即同步 Faction.memberIds（prev=null→next=factionId）·否则角色进势力但 memberIds 永不全（轩辕承案）
    if (characterData.factionId) {
      try {
        const FactionLeaderService = require('../services/factionLeaderService');
        const sync = await FactionLeaderService.syncFactionMembership(character._id, null, characterData.factionId);
        if (sync.error) {
          Logger.warn(`[Characters] 创建带势力同步拒: ${sync.error}`);
        }
      } catch (syncErr) {
        console.error('[Characters] 创建势力同步失败（不阻塞角色创建）:', syncErr.message);
      }
    }

    // 自动推断并应用日程模板（异步执行，不阻塞响应）
    if (character.gameId) {
      ScheduleTemplateService.autoApplyByCharacter({
        gameId: character.gameId,
        saveId: null,
        characterIds: [character._id],
        mode: 'fill_empty'
      }).catch(err => console.error('[Characters] 自动应用日程模板失败:', err));
    }

    // TD-B2·M2 改道（2026-09-01·丙案）：角色创建时生成**模板层**框架珠（saveId=__template__·写一次众档汲），
    // 不再逐档——开档时由 materializeTemplateForSave 物化（M3 双源兜底：模板无珠时现算）。
    // gameTime 取参照档（E5）：该 game 最新活动档（物化/编辑器侧解析·此处无档则开档时现算补）。异步不阻塞响应。
    // ★TD-QIANLONG-BATCH-HOOK（2026-09-13·雷定音「收敛为唯一入口」·判例㉑）：判断不再各写一份，
    // 四处写口一律共调 `syncTemplateBeadsAfterWrite`（缺 gameId/birthTime 的不动作语义由它内建）。
    {
      const QianlongService = require('../services/qianlongService');
      QianlongService.syncTemplateBeadsAfterWrite({ character, gameId: character.gameId, isCreate: true })
        .catch(err => console.error('[Characters] 潜龙模板珠自动生成失败:', err));
    }

    res.json({
      success: true,
      message: '角色创建成功',
      data: { id: character._id, name: character.name }
    });
  } catch (error) {
    console.error('创建角色失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * 创建带势力 → 同步 Faction.memberIds（TD-FACTION-P2-3 修复·2026-09-09 雷抓获）
 * 创建路径（单 POST/batch create）带 factionId 时，角色进势力但 memberIds 永不进 →
 * 必须补加。prev=null（新角色无旧势力）→ next=factionId·`$addToSet` 幂等。失败静默不阻塞创建。
 */
async function _syncCreateFactionMembership(character, v2Data) {
  try {
    const newFid = character?.factionId || v2Data?.factionId;
    if (!newFid) return;
    const FactionLeaderService = require('../services/factionLeaderService');
    await FactionLeaderService.syncFactionMembership(character._id, null, newFid);
  } catch (e) {
    console.error('[Characters] 创建势力同步失败（不阻塞角色创建）:', e.message);
  }
}

/**
 * POST /api/characters/batch
 * 批量创建/更新角色
 */
router.post('/batch', checkMongoDB, async (req, res) => {
  try {
    const Character = getCharacterModel();
    const { characters, gameId } = req.body;
    
    if (!Array.isArray(characters)) {
      return res.status(400).json({ success: false, message: 'characters必须是数组' });
    }
    
    // 过滤掉null值，确保所有角色对象都有效
    const validCharacters = characters.filter(char => char != null);
    if (validCharacters.length !== characters.length) {
      console.warn('[Characters] Filtered out null characters:', characters.length - validCharacters.length);
    }
    
    const results = [];
    for (const charData of validCharacters) {
      try {
        // 调试日志：记录原始数据的 _id
        console.log(`[Characters Batch] Processing: ${charData.name}, original _id: ${charData._id || charData.id || 'none'}`);

        // ★TD-WRITEGUARD P2-3（2026-09-11 小地道）· 第七路 `POST /api/characters/batch` 原先**零守**：
        //   本路是 settings 保存 NPC 的**主路**，形态为「32 键近全量 `$set` + **不跑 pre-save**」⇒
        //   出生年乱跳（`year=1` ⇒ 超龄 ⇒ 框架爆量）会**直接落库**。
        //   ★`checkBirthYear` 已在顶层引入（原 :18 = `require('../services/birthTimeGuard')` 解构行·唯一口径 `services/birthTimeGuard`·取 `baziEngine` 常量）
        //     ⇒ **不新增 require、不自己写阈值/文案**（判例㉑）。
        //   ★形态 = **per-char 失败·不中断整批**（照 `results.push({ success:false, … }); continue` 既有失败形态·原 :368-371·令 §二.3 红线 1 明令
        //     **不得**把守塞进 `ensureV2Structure`：模型层无 HTTP 语义，且 batch 要 per-char 而非整批 400）。
        //   ★`checkBirthYear(null)` 返回 `null`（`checkBirthYear`·birthTimeGuard.js 原 :42）⇒ **无 mingPan 的角色照常批量保存**。
        const cbtErr = checkBirthYear(charData?.mingPan?.birthTime);
        if (cbtErr) {
          results.push({ success: false, error: cbtErr, name: charData.name });
          continue;
        }

        const v2Data = Character.ensureV2Structure({ ...charData, gameId });
        // ★G-4a：前端草稿角色可能不自带 characterId（Character 模型 required）⇒ 批量保存静默失败
        //   既有判例：创建新世界时「向导/伙伴」两条被跳过；缺则生成稳定 id（不覆盖已有）
        if (!v2Data.characterId) {
          v2Data.characterId = `char_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        }
        
        // 调试日志：记录 ensureV2Structure 后的 _id
        console.log(`[Characters Batch] After ensureV2Structure: _id=${v2Data._id || 'none'}`);
        
        if (v2Data._id) {
          // 更新
          console.log(`[Characters Batch] Attempting to update character with _id: ${v2Data._id}`);
          // TD-FACTION-P2-3：势力归属变更需旧值比对（同步 memberIds）
          let prevFactionId;
          let prevTitle;
          if ('factionId' in v2Data) {
            const prevDoc = await Character.findById(v2Data._id).select('factionId').lean();
            prevFactionId = prevDoc?.factionId;
          }
          // TD-FACTIONREL-RANK：谱系称号旧值（埋点比对用）
          if ('factionTitle' in v2Data) {
            const prevDoc2 = await Character.findById(v2Data._id).select('factionTitle').lean();
            prevTitle = prevDoc2?.factionTitle || '';
          }
          // ★TD-QIANLONG-BATCH-HOOK（2026-09-13·雷定音「收敛为唯一入口」）：
          //   生年**前值**必须在写之前取——判"生年是否真变"用（与 PUT /:id 同判据·判例㉑）
          let prevBirthTime;
          if (v2Data.mingPan) {
            const prevMt = await Character.findById(v2Data._id).select('mingPan.birthTime').lean();
            prevBirthTime = prevMt?.mingPan?.birthTime;
          }
          const updated = await Character.findByIdAndUpdate(v2Data._id, v2Data, { new: true });
          if (updated) {
            console.log(`[Characters Batch] Successfully updated: ${updated._id}`);
            // TD-FACTIONREL-RANK：称号变更埋点（生产·用名非ID·静默）
            if ('factionTitle' in v2Data) {
              try {
                const { probe } = require('../utils/probeLogger');
                const after = updated.factionTitle || '无';
                if ((prevTitle || '无') !== after) probe('称号-编辑', `角色=${updated.name || updated._id} 称号=${prevTitle || '无'}→${after}`);
              } catch (_) { /* 埋点静默 */ }
            }
            if ('factionId' in v2Data) {
              try {
                const FactionLeaderService = require('../services/factionLeaderService');
                const sync = await FactionLeaderService.syncFactionMembership(updated._id, prevFactionId, updated.factionId);
                if (sync.error) {
                  await Character.findByIdAndUpdate(updated._id, { factionId: prevFactionId ?? null });
                  results.push({ success: false, error: sync.error, name: charData.name });
                  continue;
                }
              } catch (syncErr) {
                console.error('[Characters Batch] 势力同步失败（不阻塞保存）:', syncErr.message);
              }
            }
            // ★TD-QIANLONG-BATCH-HOOK（2026-09-13）：本路原为**零产珠钩子**的第七写口——
            //   血证：雷经 batch 建档（生年 1290000）不产珠；改生年（→1267800）亦不重产
            //   ⇒ 框架珠永停 0 颗（轩辕烈金案）。此处补接唯一入口（判例㉑）。
            {
              const QianlongService = require('../services/qianlongService');
              QianlongService.syncTemplateBeadsAfterWrite({ character: updated, gameId: updated.gameId, prevBirthTime, isCreate: false })
                .catch(err => console.error('[Characters Batch] 潜龙模板珠重建失败:', err));
            }
            results.push({ success: true, id: updated._id, action: 'update' });
          } else {
            console.log(`[Characters Batch] Character not found with _id: ${v2Data._id}, creating new...`);
            // 如果找不到角色，尝试创建新角色
            let character = await Character.create(v2Data);
            await _syncCreateFactionMembership(character, v2Data);
            // ★TD-QIANLONG-BATCH-HOOK：建档即产模板层框架珠（唯一入口）
            require('../services/qianlongService')
              .syncTemplateBeadsAfterWrite({ character, gameId: character.gameId, isCreate: true })
              .catch(err => console.error('[Characters Batch] 潜龙模板珠自动生成失败:', err));
            results.push({ success: true, id: character._id, action: 'create' });
          }
        } else {
          // 创建
          console.log(`[Characters Batch] No _id provided, creating new character`);
          let character = await Character.create(v2Data);
          await _syncCreateFactionMembership(character, v2Data);
          // ★TD-QIANLONG-BATCH-HOOK：建档即产模板层框架珠（唯一入口）
          require('../services/qianlongService')
            .syncTemplateBeadsAfterWrite({ character, gameId: character.gameId, isCreate: true })
            .catch(err => console.error('[Characters Batch] 潜龙模板珠自动生成失败:', err));
          results.push({ success: true, id: character._id, action: 'create' });
        }
      } catch (err) {
        console.error(`[Characters Batch] Error processing ${charData.name}:`, err.message);
        results.push({ success: false, error: err.message, name: charData.name });
      }
    }
    
    res.json({
      success: true,
      data: results,
      summary: {
        total: validCharacters.length,
        success: results.filter(r => r.success).length,
        failed: results.filter(r => !r.success).length
      }
    });
  } catch (error) {
    console.error('批量操作失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * POST /api/characters/import
 * 导入角色（支持SillyTavern格式）
 */
router.post('/import', checkMongoDB, async (req, res) => {
  try {
    const Character = getCharacterModel();
    const { data, format, gameId } = req.body;
    
    let characterData;
    
    if (format === 'sillytavern' || data.name) {
      // SillyTavern格式或标准格式
      characterData = importFromSillyTavern(data);
    } else {
      return res.status(400).json({ success: false, message: '不支持的导入格式' });
    }
    
    if (gameId) characterData.gameId = gameId;
    
    let character = await Character.create(characterData);

    // ★TD-QIANLONG-BATCH-HOOK（2026-09-13）：导入也是**建档写口** ⇒ 同接唯一入口
    //   （血证同 batch：凡"绕过 POST / 建档"的路，此钩子都曾整条缺失·判例㉑）
    require('../services/qianlongService')
      .syncTemplateBeadsAfterWrite({ character, gameId: character.gameId, isCreate: true })
      .catch(err => console.error('[Characters] 潜龙模板珠自动生成失败（导入路）:', err));

    res.json({
      success: true,
      message: '角色导入成功',
      data: { id: character._id, name: character.name }
    });
  } catch (error) {
    console.error('导入角色失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * GET /api/characters/:id/relationship-profile
 * 观测台：单个 NPC 与玩家的关系侧写（去数值化）
 * ⚠️ 必须注册在 /:id 之前，否则会被单角色详情路由吞掉
 */
router.get('/:id/relationship-profile', checkMongoDB, async (req, res) => {
  try {
    const { id } = req.params;
    const { saveId } = req.query;

    if (!saveId) {
      return ResponseUtil.error(res, '需要 saveId 参数', 400);
    }

    const result = await ObservatoryNpcService.getRelationshipProfile({
      saveId,
      characterId: id
    });

    return ResponseUtil.success(res, result);
  } catch (err) {
    console.error('[Characters] 获取关系侧写失败:', err);
    const statusCode = err.message && err.message.includes('不存在') ? 404 : 500;
    return ResponseUtil.error(res, err.message, statusCode);
  }
});

/**
 * GET /api/characters/:id
 * 获取单个角色详情
 */
router.get('/:id', checkMongoDB, async (req, res) => {
  try {
    const Character = getCharacterModel();
    // 双字段兼容：支持 _id 与 characterId（观测台珠子传的是 characterId）
    const character = await resolveCharacterById(Character, req.params.id, req.query.gameId);

    if (!character) {
      return res.status(404).json({ success: false, message: '角色不存在' });
    }

    let result = enrichFiveElements(character);

    // 如果传入 saveId，合并后天状态（与列表 API 保持一致）
    const { saveId, gameId: queryGameId } = req.query;
    if (saveId) {
      try {
        const SaveStateService = require('../services/saveStateService');
        const ScheduleService = require('../services/scheduleService');
        const PositionAuthority = require('../services/characterPositionAuthority');
        const { UserSave, Scene } = require('../models');

        // SaveStateService 内部已兼容 _id / characterId
        const state = await SaveStateService.getCharacterState(saveId, character._id.toString());
        // ★M9/M20：D-3 仍读一次存档取 gameTime（planned 用；主值由 queryLocation 内部再读）
        let save = null;
        try { save = await UserSave.findById(saveId).lean(); } catch (_) { save = null; }
        const saveGameTime = save?.data?.worldState?.gameTime || null;
        // ★M20 W-9：D-3 与 D-1 同源——主值也走第4套链（账A→人锚→日程→Chronicle）；planned 仍=账E→账D
        const WorldLocationService = require('../services/worldLocationService');
        let plannedLocation = state?.currentLocation || character.runtimeState?.currentLocation || '';
        let resolved = null;
        try {
          resolved = await WorldLocationService.queryLocation({
            entityId: character._id.toString(),
            entityType: 'character',
            gameId: character.gameId || save?.gameId || queryGameId,
            saveId,
            gameTime: saveGameTime,
            playerContext: {}
          });
        } catch (locErr) {
          console.warn('[Characters] 详情第4套链位置失败（回落 planned）:', locErr.message);
          resolved = null;
        }
        const resolvedScene = resolved && resolved.sceneId ? resolved.sceneId : '';
        let currentLocation = resolvedScene || plannedLocation;
        // ★M20-P4 修（与 D-1 同源）：日程层 source 有 creator_lock/special/current_hexagram/relationship/base/default
        //   等多种，旧写法只认 'schedule' 字面 ⇒ 其余一律 'none' ⇒ 真机「有值却报 来源=none」。
        //   修法：日程层一律归 'schedule'（第4套链除 attach/presence/chronicle/action 四个特例外都出自日程层）。
        // ★★TD-20261106-ACTION-DOMAIN-P4 §二 B-2 · **追令 B-4**：详情 `sourceOf` **只增 `action` 一格**
        //   —— 详情走 `queryLocation` 单条口（已同源接行动层）⇒ 与列表 `resolvedLocationSource` 同一判定；
        //   ★不落 `schedule` 兜底（否则是"指认错误的权威"：位置是行动域给的，不是日程给的）。
        const sourceOf = (src) => (src === 'companion_displacement' ? 'attach'
          : (src === 'presence' ? 'presence'
            : (src === 'chronicle' ? 'chronicle'
              : (src === 'action' ? 'action' : 'schedule'))));
        const locationSource = resolvedScene ? sourceOf(resolved.source) : (plannedLocation ? 'schedule' : 'none');
        // 把 sceneId 映射为中文场景名（current 与 planned 各自解析）
        const currentLocationName = currentLocation
          ? (await Scene.findOne({ sceneId: currentLocation, gameId: character.gameId }).lean())?.sceneName || await SceneNameResolver.resolve(character.gameId, currentLocation)
          : '';
        const plannedLocationName = plannedLocation
          ? (await Scene.findOne({ sceneId: plannedLocation, gameId: character.gameId }).lean())?.sceneName || await SceneNameResolver.resolve(character.gameId, plannedLocation)
          : '';

        if (state) {
          // Y-E3 消费端埋点（2026-08-25）：显影层 API 透出可见性——角色/爻位/条数（验证「显影写入→API→前端」链路）
          try {
            const mf = state.houtian?.manifestations || {};
            if (Object.keys(mf).length) {
              const { probe } = require('../utils/probeLogger');
              probe('观测-显影', '角色=' + (character?.characterName || character?.name || character?._id) + '(' + character?._id + ') 显影爻位=[' + Object.keys(mf).join(',') + '] 条数=' + Object.keys(mf).length);
            }
          } catch (_) { /* 埋点静默 */ }
          result = {
            ...result,
            _state: state,
            currentLocation,
            plannedLocation,
            plannedLocationName,
            locationSource,
            currentLocationName,
            // TD-YAOCHAIN-P3 关1补（2026-08-22）：详情端点对齐列表端点三态投影——
            // 卦名=结果 / 形相=过程 / history=日志。旧逻辑只在 acquiredHexagram.name
            // 存在时才构造 acquired（★7 闸下恒空壳 → yaoHistory/houtian 全丢），
            // 主窗口角色卡兜底渲染（★2A 端点失败时读 detail.acquired.houtian）因此断链。
            acquired: {
              // Y-E3（2026-08-25 消费端接线）：currentHexagram 实算回退——★7 闸下 acquiredHexagram 恒空壳，
              // 主窗口/观测台看不到「卦象变了」；用 manifestationBaseline.lines 实算当前卦（nameFromLines 与批次B同源）
              currentHexagram: state.acquiredHexagram?.name
                || (state.houtian?.manifestationBaseline?.lines ? (() => { try { const HSE = require('../services/houtianStateEngine'); return HSE.nameFromLines(state.houtian.manifestationBaseline.lines) || ''; } catch (_) { return ''; } })() : '')
                || result.acquired?.currentHexagram || '',
              symbol: state.acquiredHexagram?.symbol || result.acquired?.symbol || '',
              yaoHistory: state.yaoHistory || [],
              // 形相层投影（Y-P2 落档后真实数据；旧档空壳走 undefined 兜底，勿构造假值）
              houtian: state.houtian || undefined,
              // Y-E3（2026-08-25 雷定音：先埋点才能知道链路通不通）：爻辞显影层透出——
              // manifestations = { yaoIndex: 显影文本 }（九为色——日/月/年复核覆写）；前端角色卡爻辞显示消费
              manifestations: state.houtian?.manifestations || undefined
            }
          };
        } else if (currentLocation) {
          result = { ...result, currentLocation, currentLocationName, plannedLocation, plannedLocationName, locationSource };
        } else {
          // ★M9：两者都空也 additive 暴露三键（乙：可观测；不改变既有键语义）
          result = { ...result, currentLocation, currentLocationName, plannedLocation, plannedLocationName, locationSource };
        }
      } catch (stateErr) {
        console.warn('[Characters] 合并存档状态失败:', stateErr.message);
      }
      // ★2026-09-24（雷「相识标签可以用上了」）：相识判定接线——玩家珠串中提及该 NPC 的经历珠计数
      //   （acquaintanceService 单入口·v0 判据·N-0 初见珠落地后换源）。失败/无档 ⇒ 不挂键（前端回落旧行为）。
      try {
        const Acq = require('../services/acquaintanceService');
        const acq = await Acq.getAcquaintance({
          gameId: character.gameId || queryGameId,
          saveId,
          characterId: character._id.toString()
        });
        if (acq) result = { ...result, acquaintance: acq };
      } catch (_) { /* 相识判定失败不阻塞详情 */ }
      // ★TD-20260926-COGGATE（N-1 认知闸）：并列 `cognition` 键——`acquaintance` 键**不动**（Q5 源码钉），
      //   cognition.state ∈ 初见/相识/闻名（闻名=未相识 ∧ 势力首领 Faction.leaderId 命中·雷定音最小闻名面）。
      //   saveId 在才挂·无玩家指针 ⇒ null ⇒ 不挂键（缺省诚实·前端回落旧映射）。
      try {
        const AcqCog = require('../services/acquaintanceService');
        const cogMap = await AcqCog.getCognitionStates({
          gameId: character.gameId || queryGameId,
          saveId,
          characterIds: [character._id.toString()]
        });
        const cogState = cogMap ? cogMap.get(character._id.toString()) : null;
        if (cogState) result = { ...result, cognition: { state: cogState } };
      } catch (_) { /* 认知判定失败不阻塞详情 */ }
    }
    
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('获取角色详情失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * PUT /api/characters/:id
 * 更新角色
 */
router.put('/:id', checkMongoDB, validateBody(characterSchemas.updateCharacter), async (req, res) => {
  try {
    const Character = getCharacterModel();
    const data = req.body;

    // 双字段兼容：先解析出目标角色（支持 _id 与 characterId）
    const target = await resolveCharacterById(Character, req.params.id, data.gameId || req.query.gameId);
    if (!target) {
      return res.status(404).json({ success: false, message: '角色不存在' });
    }

    // 增量合并：避免部分字段更新导致其他 V3 字段被覆盖或 name 等字段丢失
    const existing = target.toObject ? target.toObject() : target;
    const merged = deepMerge(existing, data);
    // TD-QIANLONG-EMB-6 防御（2026-09-03 雷定音·防 framework 乱跳）：出生年合理性校验——
    // 大荒历真实出生年都在百万级（现有角色 1240000~1269800·历法起点 1270000）。填 year=1/负数/missing
    // 会被时间换算成 127万岁·框架爆掉乱跳。此处拦截并提示（before ensureV2Structure）。
    // ★TD-BEADGUARD P2：判据/文案改由**唯一一处** services/birthTimeGuard 提供（本处原为第三份手抄口径）
    const btimeErr = checkBirthYear((merged?.mingPan && merged.mingPan.birthTime) || data?.mingPan?.birthTime);
    if (btimeErr) {
      return res.status(400).json({ success: false, message: btimeErr });
    }
    const characterData = Character.ensureV2Structure(merged);

    const character = await Character.findByIdAndUpdate(
      target._id,
      characterData,
      { new: true }
    );

    if (!character) {
      return res.status(404).json({ success: false, message: '角色不存在' });
    }

    // TD-FACTION-P2-3：势力归属变更 → memberIds 双向同步（先角色后势力，首领跳槽拒绝）
    if ('factionId' in data || 'factionRole' in data) {
      try {
        const FactionLeaderService = require('../services/factionLeaderService');
        const sync = await FactionLeaderService.syncFactionMembership(character._id, existing.factionId, character.factionId);
        if (sync.error) {
          // 回滚角色归属字段，报 409
          await Character.findByIdAndUpdate(character._id, { factionId: existing.factionId ?? null, factionRole: existing.factionRole });
          return res.status(409).json({ success: false, message: sync.error });
        }
      } catch (syncErr) {
        console.error('[Characters] 势力同步失败（不阻塞角色保存）:', syncErr.message);
      }
    }

    // TD-FACTIONREL-RANK（势力谱系·称号·身份层）：factionTitle 变更 → 埋点（生产·用名非ID·静默）
    if ('factionTitle' in data) {
      try {
        const { probe } = require('../utils/probeLogger');
        const before = existing.factionTitle || '无';
        const after = character.factionTitle || '无';
        if (before !== after) probe('称号-编辑', `角色=${character.name || character._id} 称号=${before}→${after}`);
      } catch (_) { /* 埋点静默 */ }
    }
    
    // TD-QIANLONG-B2 实测抓获（2026-09-02 雷·李长风 7 世珠案）：通用更新路由是角色卡 birthTime
    // 的实际保存通路（charBirth* 字段经此落库）——TD-A2 钩子只挂 POST create+PUT /mingpan，
    // 此路改生年不触发重建→框架珠停在旧岁数。补：birthTime 变更即模板层 force 重建（异步不阻塞）。
    const _btChanged = JSON.stringify(existing.mingPan?.birthTime || null) !== JSON.stringify(character.mingPan?.birthTime || null);
    if (_btChanged && character.gameId) {
      const QianlongService = require('../services/qianlongService');
      QianlongService.syncTemplateBeadsAfterWrite({ character, gameId: character.gameId, prevBirthTime: existing.mingPan?.birthTime, isCreate: false })
        .catch(err => console.error('[Characters] 潜龙模板珠重建失败:', err));
    }

    res.json({
      success: true,
      message: '角色更新成功',
      data: character
    });
  } catch (error) {
    console.error('更新角色失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * DELETE /api/characters/:id
 * 删除角色
 */
router.delete('/:id', checkMongoDB, async (req, res) => {
  try {
    const Character = getCharacterModel();
    // 双字段兼容：支持 _id 与 characterId
    const target = await resolveCharacterById(Character, req.params.id, req.query.gameId);
    if (!target) {
      return res.status(404).json({ success: false, message: '角色不存在' });
    }

    const result = await Character.findByIdAndDelete(target._id);

    if (!result) {
      return res.status(404).json({ success: false, message: '角色不存在' });
    }

    // TD-FACTION-P2-3：删除角色 → 从所属势力 memberIds 移除（防漂移）；若删除的是首领，清首领位+卦象待定
    if (result.factionId) {
      try {
        const Faction = getFactionModel();
        if (Faction) {
          const f = await Faction.findById(result.factionId);
          if (f) {
            const wasLeader = String(f.leaderId) === String(result._id);
            f.memberIds = (f.memberIds || []).filter(id => String(id) !== String(result._id));
            if (wasLeader) {
              f.leaderId = null;
              f.hexagram = '';
              f.dynamics = { ...(f.dynamics?.toObject?.() || f.dynamics || {}), lastShiftAt: new Date(), shiftReason: 'leader_removed' };
            }
            await f.save();
            try {
              const { probe } = require('../utils/probeLogger');
              probe('势力-删角色', `角色=${result.name || result._id} 势力=${f.name} 首领位=${wasLeader ? '已清空(leader_removed)' : '非首领'} 剩余成员=${f.memberIds.length}`);
            } catch (_) { /* 埋点静默 */ }
          }
        }
      } catch (e) { console.error('[Characters] 删除后势力同步失败:', e.message); }
    }
    
    res.json({ success: true, message: '角色已删除' });
  } catch (error) {
    console.error('删除角色失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * GET /api/characters/:id/export
 * 导出角色
 */
router.get('/:id/export', checkMongoDB, async (req, res) => {
  try {
    const Character = getCharacterModel();
    const { format, gameId } = req.query;

    // 双字段兼容：支持 _id 与 characterId
    const character = await resolveCharacterById(Character, req.params.id, gameId);
    if (!character) {
      return res.status(404).json({ success: false, message: '角色不存在' });
    }
    
    let exportData;
    if (format === 'sillytavern') {
      exportData = character.toSillyTavern ? character.toSillyTavern() : convertToSillyTavern(character);
    } else {
      exportData = character.toObject ? character.toObject() : character;
    }
    
    res.json({
      success: true,
      format: format || 'native',
      data: exportData
    });
  } catch (error) {
    console.error('导出角色失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * POST /api/characters/:id/lorebook/link
 * 关联世界书条目
 */
router.post('/:id/lorebook/link', checkMongoDB, async (req, res) => {
  try {
    const Character = getCharacterModel();
    const { entryIds, mode, gameId } = req.body;

    // 双字段兼容：支持 _id 与 characterId
    const character = await resolveCharacterById(Character, req.params.id, gameId);
    if (!character) {
      return res.status(404).json({ success: false, message: '角色不存在' });
    }
    
    // 更新关联
    if (entryIds) {
      character.lorebook.linkedEntryIds = entryIds.map(id => 
        mongoose.Types.ObjectId.isValid(id) ? new mongoose.Types.ObjectId(id) : id
      );
    }
    if (mode) {
      character.lorebook.linkMode = mode;
    }
    
    await character.save();
    
    res.json({
      success: true,
      message: '世界书关联已更新',
      data: {
        linkMode: character.lorebook.linkMode,
        linkedCount: character.lorebook.linkedEntryIds.length
      }
    });
  } catch (error) {
    console.error('关联世界书失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * GET /api/characters/:id/lorebook
 * 获取角色的世界书内容
 */
router.get('/:id/lorebook', checkMongoDB, async (req, res) => {
  try {
    const Character = getCharacterModel();
    // 双字段兼容：支持 _id 与 characterId
    const character = await resolveCharacterById(Character, req.params.id, req.query.gameId);

    if (!character) {
      return res.status(404).json({ success: false, message: '角色不存在' });
    }
    
    res.json({
      success: true,
      data: {
        entries: character.lorebook.entries,
        linkMode: character.lorebook.linkMode,
        linkedEntryIds: character.lorebook.linkedEntryIds
      }
    });
  } catch (error) {
    console.error('获取世界书失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// ========== 卦象相核 API ==========

/**
 * GET /api/characters/hexagram/options
 * 获取所有可用卦象选项
 */
router.get('/hexagram/options', checkMongoDB, async (req, res) => {
  try {
    const HexagramDeriver = require('../services/hexagramDeriver');
    const options = HexagramDeriver.getHexagramOptions();
    res.json({ success: true, data: options });
  } catch (error) {
    console.error('获取卦象选项失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * POST /api/characters/hexagram/derive
 * 从先天相核数据推导观法参数
 */
router.post('/hexagram/derive', checkMongoDB, async (req, res) => {
  try {
    const { congenital } = req.body;
    if (!congenital?.hexagram?.name) {
      return res.status(400).json({ success: false, message: '请提供先天相核数据（至少包含本命卦名称）' });
    }

    const HexagramDeriver = require('../services/hexagramDeriver');
    const protocol = HexagramDeriver.deriveObservationProtocol(congenital);

    res.json({ success: true, data: protocol });
  } catch (error) {
    console.error('推导观法参数失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * POST /api/characters/hexagram/resonance
 * 计算两枚卦象的缘相效果
 */
router.post('/hexagram/resonance', checkMongoDB, async (req, res) => {
  try {
    const { hexagramA, hexagramB } = req.body;
    if (!hexagramA || !hexagramB) {
      return res.status(400).json({ success: false, message: '请提供两枚卦象名称' });
    }

    const RelationalService = require('../services/relationalService');
    const resonance = RelationalService.calculateResonance(hexagramA, hexagramB);

    res.json({ success: true, data: resonance });
  } catch (error) {
    console.error('计算缘相失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * GET /api/characters/hexagram/detail-levels
 * 获取描述粒度选项
 */
router.get('/hexagram/detail-levels', checkMongoDB, async (req, res) => {
  try {
    const CharacterDetailLevel = require('../services/characterDetailLevel');
    const levels = CharacterDetailLevel.getAvailableLevels();
    res.json({ success: true, data: levels });
  } catch (error) {
    console.error('获取描述粒度选项失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * POST /api/characters/hexagram/derive-yao
 * AI 推导六爻 - 根据角色描述自动拆解为六爻形相
 */
router.post('/hexagram/derive-yao', async (req, res) => {
  try {
    const { description, congenital, aiSettings } = req.body;
    if (!description) {
      return res.status(400).json({ success: false, message: '请提供角色描述' });
    }
    if (!aiSettings?.apiKey) {
      return res.status(400).json({ success: false, message: '请提供 AI 配置（apiKey）' });
    }

    const HexagramDeriver = require('../services/hexagramDeriver');
    const yaos = await HexagramDeriver.deriveSixYaoWithAI(description, congenital || {}, aiSettings);

    // ★判例㉒：AI 只给出部分爻时不得报「✅ 推导完成」——空爻是补位来的，必须如实回报。
    const filledCount = yaos.filter(y => (y.physicalDetail || '').trim() && (y.spatialEvent || '').trim()).length;
    const complete = filledCount >= 6;
    res.json({
      success: true,
      data: yaos,
      complete,
      filledCount,
      message: complete ? '六爻推导完成' : `AI 只给出了 ${filledCount}/6 爻的有效内容（其余为补位空爻）——请手填或重试`
    });
  } catch (error) {
    const msg = String(error.message || '');
    console.error('[Hexagram] AI 六爻推导失败:', msg);
    // ★归因诚实化（判例㉒ 不许说谎报）：区分「上游没按格式返回」「连不上」「鉴权/限流」，
    //   不再一律 500「服务器故障」。AI 返回 200 但内容不可解析 ⇒ **上游响应不合格 = 502**，
    //   文案要给出人话与可执行动作（重试 / 换模型），而不是让玩家以为后端崩了。
    const isConnectionError = msg.includes('无法连接到 AI API') || msg.includes('响应异常');
    const isAuthError = msg.includes('鉴权失败');
    const isRateLimit = msg.includes('限流');
    const isFormatError = msg.includes('无法从 AI 响应中提取 JSON 数组');
    const statusCode = isAuthError ? 401
      : isRateLimit ? 429
      : (isFormatError || isConnectionError) ? 502
      : 500;
    const message = isFormatError
      ? `AI 未按要求返回六爻 JSON 数组：模型/预设不满足格式要求（不是服务器故障）。请重试一次，或改用指令跟随更好的模型/预设。原始信息：${msg}`
      : msg;
    res.status(statusCode).json({
      success: false,
      code: isFormatError ? 'AI_RESPONSE_UNPARSEABLE' : (isAuthError ? 'AI_AUTH_FAILED' : (isRateLimit ? 'AI_RATE_LIMITED' : undefined)),
      message,
      detail: isFormatError ? msg : undefined
    });
  }
});

// ========== 命星系统 API（Agent-F/G 前端适配）==========

/**
 * GET /api/characters/:id/celestial
 * 获取角色的命星数据
 */
router.get('/:id/celestial', checkMongoDB, async (req, res) => {
  try {
    const Character = getCharacterModel();
    // 双字段兼容：支持 _id 与 characterId
    const character = await resolveCharacterById(Character, req.params.id, req.query.gameId);
    if (!character) {
      return res.status(404).json({ success: false, message: '角色不存在' });
    }
    const celestial = normalizeCharacterData(character)?.congenital?.objectAnchors?.celestial;
    res.json({
      success: true,
      data: celestial || null,
      hasCelestial: !!(celestial && celestial.star && celestial.star.name)
    });
  } catch (error) {
    console.error('[Characters] 获取命星失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * POST /api/characters/:id/celestial/derive
 * 根据本命卦推导默认命星（不保存）
 */
router.post('/:id/celestial/derive', checkMongoDB, async (req, res) => {
  try {
    const Character = getCharacterModel();
    const { gameId } = req.body;
    // 双字段兼容：支持 _id 与 characterId
    const character = await resolveCharacterById(Character, req.params.id, gameId);
    if (!character) {
      return res.status(404).json({ success: false, message: '角色不存在' });
    }
    const hexagramName = getEffectiveHexagram(character) || '坎';
    const derived = Character.deriveDefaultStar(hexagramName);
    const bond = Character.deriveDefaultBond(derived.name);
    const resonance = Character.deriveDefaultResonance(derived);
    res.json({
      success: true,
      data: { star: derived, bond, resonance, jupiter: { currentPosition: null, effect: null } }
    });
  } catch (error) {
    console.error('[Characters] 推导命星失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * POST /api/characters/:id/celestial/resonance
 * 计算角色在当前天象下的共振状态
 * @body {Object} worldState - { year, month, day, hour, hourName, currentLocation }
 */
router.post('/:id/celestial/resonance', checkMongoDB, async (req, res) => {
  try {
    const Character = getCharacterModel();
    const { gameId } = req.body;
    // 双字段兼容：支持 _id 与 characterId
    const character = await resolveCharacterById(Character, req.params.id, gameId);
    if (!character) {
      return res.status(404).json({ success: false, message: '角色不存在' });
    }

    const celestialEngine = require('../services/celestialEngine');
    const worldState = req.body.worldState || {};
    // ★★TD-20260917-BATCHB · E-1（雷定音 2026-09-17：「**我们游戏内的时间只认辰**」）────────────
    //   改前 = `Math.floor((worldState.hour || 0) / 2) % 12` —— 把入参按 **24 小时制**折一次辰。
    //   定音后 `hour` 的**唯一单位 = 辰位 0..11** ⇒ 再折就是**二次换算**（辰 8 → 4；且 `floor(h/2)`
    //   在 h≤11 时最大只到 5 ⇒ 未/申/酉/戌/亥 恒不可达）——与已删的 `celestialEngine.hourToBranchIndex`
    //   **同一个原式**（TD-CALIBER C-2 的漏网处；因本端点当时**无调用方**而未暴露）。
    //   ★失败必须响亮（雷定音「静默降级禁止」）：越界值**不静默**——打 warn + 落探针，再按辰位取模兜底。
    //   ★本端点在施工时**全仓无调用方**（前端 grep 0）⇒ 属休眠面的口径纠正，不改变任何现役行为。
    const rawHour = worldState.hour;
    const hourOutOfRange = typeof rawHour === 'number' && (rawHour < 0 || rawHour > 11);
    if (hourOutOfRange) {
      Logger.warn(`[CelestialResonance] worldState.hour=${rawHour} 越出辰位 0..11（游戏内时间只认辰）⇒ 按辰位取模兜底`);
      try {
        const { probe } = require('../utils/probeLogger');
        probe('hourchen-resonance-越界', `角色=${req.params.id} hour=${rawHour}`);
      } catch (_) { /* 埋点静默·不阻塞主链 */ }
    }
    const hourIndex = hourOutOfRange ? ((rawHour % 12) + 12) % 12 : (rawHour || 0);
    const gameTime = {
      month: worldState.month || 1,
      lunarDay: worldState.day || 1,
      hourIndex,
      day: worldState.day || 1,
      season: worldState.season || (worldState.month <= 3 ? '春' : worldState.month <= 6 ? '夏' : worldState.month <= 9 ? '秋' : '冬'),
      currentWeather: worldState.currentWeather || worldState.weather || 'CLEAR'
    };
    const regionPath = worldState.currentLocation ? [worldState.currentLocation] : ['九州'];

    const currentCelestial = celestialEngine.deriveCurrentCelestial(gameTime, regionPath, []);
    const resonance = celestialEngine.calculateStarResonance(character, currentCelestial);

    res.json({
      success: true,
      data: {
        resonance,
        celestial: {
          compositeHex: currentCelestial.composite.hexagram,
          compositeElement: currentCelestial.composite.element,
          layers: currentCelestial.layers
        }
      }
    });
  } catch (error) {
    console.error('[Characters] 共振计算失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

// ========== 辅助函数 ==========

// ensureV2Structure 与 normalizeCelestialInCongenital 已下沉到 Character Model 层
// 请使用 Character.ensureV2Structure(data) 和 Character.normalizeCelestialInCongenital(congenital)


// ═══════════════════════════════════════════
// 先天八字命盘 API（Agent-H）
// ═══════════════════════════════════════════

/**
 * PUT /api/characters/:id/mingpan
 * 更新角色命盘（出生时间、性别、修为、大限配置）
 * 触发自动排盘
 */
router.put('/:id/mingpan', checkMongoDB, async (req, res) => {
  try {
    const Character = getCharacterModel();
    const { birthTime, gender, cultivation, daXianConfig, gameId } = req.body;

    // 双字段兼容：支持 _id 与 characterId
    const character = await resolveCharacterById(Character, req.params.id, gameId);
    if (!character) {
      return res.status(404).json({ success: false, message: '角色不存在' });
    }

    // 更新性别
    if (gender) character.gender = gender;

    // 更新修为
    if (cultivation) {
      // M-1（TD-20260918-BATCHM）：原封闭枚举在 `models/character.js` 的基座内联——基座已收口为共享
      //   sub-schema（`realm` 不带 enum·因玩家壳是自由文本）⇒ 枚举校验**落到本 NPC 写口**（P0 定音：
      //   "NPC 写口仍拒非法 realm"）。★fail-loud **拒绝**，**不做**静默钳制/就地强转（P0 令 §一.4）。
      const _realm = cultivation.realm;
      if (_realm !== undefined && _realm !== null && !NPC_REALM_ENUM.includes(_realm)) {
        return res.status(400).json({
          success: false,
          message: `修为境界非法：${_realm}（NPC 侧合法值：${NPC_REALM_ENUM.join('、')}）`
        });
      }
      character.cultivation = { ...character.cultivation, ...cultivation };
    }

    // 出生时间变更 → 重新排盘（根据修为境界自动选择步长）
    if (birthTime) {
      // ★TD-WRITEGUARD P2-3（2026-09-11 小地道）· 第六路 `PUT /api/characters/:id/mingpan` 原先**零守**：
      //   本路是「无条件整体覆盖·**已是服务端权威**」（令 §三 P2-2.6：不改其重算逻辑，只补 guard）。
      //   文案来源 = **唯一一处** `BIRTH_YEAR_GUARD_MESSAGE`（birthTimeGuard.js·原 :33-34·今 :39-40）（`checkBirthYear` 已在 :18 引入——原 :18 = `require('../services/birthTimeGuard')` 解构行）。
      const cbtErr = checkBirthYear(birthTime);
      if (cbtErr) {
        return res.status(400).json({ success: false, message: cbtErr });
      }
      const baziEngine = require('../services/baziEngine');
      const realm = character.cultivation?.realm;
      const stepYears = daXianConfig?.stepYears || baziEngine.getStepYearsByRealm(realm);
      const pan = baziEngine.deriveMingPan(birthTime, character.gender, stepYears, realm);
      character.mingPan = {
        birthTime,
        ...pan,
        daXianConfig: { stepYears }
      };
    }

    await character.save();

    // TD-B2·M2 改道：birthTime 变更 → **模板层**框架珠强制重建（force=true·只拆 pristine 骨架·
    // 填过血肉的框架珠与事件珠不触碰·planFrameworkRegen 保肉不双生）；旧档不动（self-contained·
    // 各档可用编辑器「同步到当前档」显式对账）；参照档 gameTime 由 ensureTemplateBeads 内建解析（E5）
    if (birthTime && character.gameId) {
      const QianlongService = require('../services/qianlongService');
      // ★TD-QIANLONG-BATCH-HOOK：命盘端点=用户显式提交 birthTime ⇒ 显式 force（语义与改前逐字等价）
      QianlongService.syncTemplateBeadsAfterWrite({ character, gameId: character.gameId, isCreate: false, force: true })
        .catch(err => console.error('[Characters] 潜龙模板珠重建失败:', err));
    }
    res.json({
      success: true,
      message: '命盘更新成功',
      data: {
        gender: character.gender,
        cultivation: character.cultivation,
        mingPan: character.mingPan
      }
    });
  } catch (error) {
    console.error('[Characters] 更新命盘失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * GET /api/characters/:id/mingpan
 * 读取角色命盘
 */
router.get('/:id/mingpan', checkMongoDB, async (req, res) => {
  try {
    const Character = getCharacterModel();
    // 双字段兼容：支持 _id 与 characterId
    const character = await resolveCharacterById(Character, req.params.id, req.query.gameId);
    if (!character) {
      return res.status(404).json({ success: false, message: '角色不存在' });
    }

    const { mingPan, gender, cultivation } = character;

    res.json({
      success: true,
      data: {
        gender,
        cultivation,
        mingPan,
        hasMingPan: !!(mingPan?.bazi?.year)
      }
    });
  } catch (error) {
    console.error('[Characters] 读取命盘失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * POST /api/characters/:id/mingpan/daxian
 * 查询角色当前大运
 * @body {Object} gameTime - { year, month, day }
 */
router.post('/:id/mingpan/daxian', checkMongoDB, async (req, res) => {
  try {
    const Character = getCharacterModel();
    const { gameId } = req.body;
    // 双字段兼容：支持 _id 与 characterId
    const character = await resolveCharacterById(Character, req.params.id, gameId);
    if (!character) {
      return res.status(404).json({ success: false, message: '角色不存在' });
    }

    if (!character.mingPan?.birthTime) {
      return res.status(400).json({ success: false, message: '角色未设定命盘' });
    }

    const baziEngine = require('../services/baziEngine');
    const gameTime = req.body.gameTime || req.body.worldState || {};
    const currentDaXian = baziEngine.getCurrentDaXian(character.mingPan, gameTime);
    const currentLiuNian = baziEngine.getCurrentLiuNian(gameTime.year || 1);
    const age = baziEngine.getCharacterAge(character.mingPan.birthTime, gameTime);

    res.json({
      success: true,
      data: {
        age,
        currentDaXian,
        currentLiuNian,
        birthTime: character.mingPan.birthTime,
        daXianConfig: character.mingPan.daXianConfig
      }
    });
  } catch (error) {
    console.error('[Characters] 查询大运失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * 从SillyTavern格式导入
 */
function importFromSillyTavern(data) {
  return {
    name: data.name,
    visual: {
      avatar: '',
      color: '#8a6d3b',
      emotionCGs: {}
    },
    core: {
      description: data.description || '',
      personality: data.personality || '',
      scenario: data.scenario || '',
      firstMessage: data.first_mes || '',
      worldConnection: { faction: '', location: '' }
    },
    activation: { keys: [], priority: 100, enabled: true },
    examples: {
      style: '',
      dialogues: parseSillyTavernExamples(data.mes_example)
    },
    lorebook: { entries: [], linkMode: 'MANUAL', linkedEntryIds: [] },
    injection: {
      characterNote: { 
        content: data.creatorcomment || '', 
        depth: 0, 
        frequency: 1, 
        role: 'system' 
      },
      postHistory: { content: '', enabled: false }
    },
    relationship: { favor: 50, trust: 50, mood: '平静' },
    meta: {
      description: '',
      tags: data.tags || [],
      creator: data.creator || '',
      version: data.character_version || '2.0.0',
      createdAt: new Date(),
      updatedAt: new Date()
    },
    gameId: null
  };
}

/**
 * 解析SillyTavern示例对话
 */
function parseSillyTavernExamples(exampleText) {
  if (!exampleText) return [];
  
  const dialogues = [];
  const parts = exampleText.split('<START>');
  
  for (const part of parts) {
    if (!part.trim()) continue;
    
    const lines = part.trim().split('\n');
    let userMsg = '';
    let charMsg = '';
    
    for (const line of lines) {
      if (line.startsWith('{{user}}:')) {
        userMsg = line.replace('{{user}}:', '').trim();
      } else if (line.startsWith('{{char}}:')) {
        charMsg = line.replace('{{char}}:', '').trim();
      }
    }
    
    if (userMsg || charMsg) {
      dialogues.push({ user: userMsg, character: charMsg, annotation: '' });
    }
  }
  
  return dialogues;
}

/**
 * 转换为SillyTavern格式
 */
function convertToSillyTavern(character) {
  return {
    name: character.name,
    description: character.core?.description || '',
    personality: character.core?.personality || '',
    scenario: character.core?.scenario || '',
    first_mes: character.core?.firstMessage || '',
    mes_example: character.examples?.dialogues?.map(d => 
      `<START>\n{{user}}: ${d.user}\n{{char}}: ${d.character}`
    ).join('\n') || '',
    creatorcomment: character.injection?.characterNote?.content || '',
    tags: character.meta?.tags || [],
    creator: character.meta?.creator || '',
    character_version: character.meta?.version || '2.0.0'
  };
}

module.exports = router;