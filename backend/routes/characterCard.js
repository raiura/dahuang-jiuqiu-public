const express = require('express');
const router = express.Router();
const { UserCharacter, UserSave, Faction } = require('../models');
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const CharacterService = require('../services/characterService');
// ★TD-BEADGUARD P2·B1：出生年写入口守（**唯一一处**·NPC 侧 routes/characters.js 同调此模块·判例㉑）
const { checkBirthYear } = require('../services/birthTimeGuard');
// ★TD-PLAYERGUARD P2-5（2026-09-11 小地道）：玩家侧命盘把门（**唯一一处实现**·判例㉑）
//   ★本模块**绝不含** `checkBirthYear`：真库 10 份 usersaves 的 `birthTime.year` 全是 1（< 1e6）
//     ⇒ 一 400 就会让「同步到当前存档」当场断链（施工令 §二.3 红线 1）。
const { applyUserMingPanAuthority, acceptedClientMingPanKeys } = require('../services/userMingPanGuard');
// ★TD-PLAYERGUARD P2-7.6（2026-09-11 小地道）：`mingPan.birthTime` 的**转型失败**（mongoose `CastError`）
//   翻译器（唯 400 面·P3 BY-4）。★**不是** `checkBirthYear`：红线 1 仍有效（真库 10 份 saves 的 `year`
//   全是 1，判年下限会让「同步到当前存档」当场 400）。
const { checkBirthTimeCastError } = require('../services/birthTimeGuard');
const { probe } = require('../utils/probeLogger');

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
 * 获取玩家角色卡（V3格式）
 * GET /api/user/character-card?saveId=xxx
 *
 * 逻辑:
 * 1. 若提供 saveId，从 UserSave.data.userCharacter 读取（存档级角色卡）
 * 2. 若无 saveId，从 UserCharacter 读取当前激活角色（全局模板）
 * 3. 返回 V3 格式完整角色卡（含 core/congenital/observationProtocol/mingPan/acquiredObservation）
 */
router.get('/', async (req, res) => {
  try {
    const userId = req.userId;
    const { saveId } = req.query;

    Logger.info('[CharacterCard API] GET / - userId:', userId, 'saveId:', saveId);

    let result = null;
    let source = '';
    let promptValue = '';

    if (saveId) {
      // 从存档读取角色卡
      const save = await UserSave.findOne({ _id: saveId, userId });
      if (!save) {
        return ResponseUtil.error(res, '存档不存在', 404);
      }

      // TRACK-2026-0722-WATCH: 通过 CharacterService 回查 UserCharacter 集合，
      // 合并 acquiredObservation，避免 UserSave.data.userCharacter Schema 字段不足导致卦象丢失
      const fullCharacter = await CharacterService.getUserCharacter(userId, saveId);
      if (fullCharacter) {
        result = fullCharacter.toCharacterCard ? fullCharacter.toCharacterCard() : fullCharacter;
        // ★UC-ISO P1 第2批：模型 toCharacterCard() 白名单不含 prompt，会截断已合并好的快照 prompt；路由出口显式补回
        promptValue = (fullCharacter.prompt !== undefined && fullCharacter.prompt !== null) ? fullCharacter.prompt : '';
        source = 'save-via-character-service';
      } else {
        // ★TD-20261228-UC-ISO-P0：按档读取不再回退全局激活角色冒充本档玩家（原 save-fallback-global 退役）——
        //   档内无有效玩家快照时返回 404，由调用方明确感知「该档未设玩家角色」，不注入别的角色。
        return ResponseUtil.error(res, '该存档尚未创建角色卡', 404);
      }
    } else {
      // 从全局角色模板读取
      const character = await UserCharacter.findOne({ userId, isActive: true });
      if (!character) {
        // 降级：返回该用户的第一个角色（如果没有激活角色）
        const first = await UserCharacter.findOne({ userId }).sort({ createdAt: -1 });
        if (!first) {
          return ResponseUtil.error(res, '尚未创建角色', 404);
        }
        result = first.toCharacterCard();
        promptValue = first.prompt || '';
        source = 'character-fallback';
      } else {
        result = character.toCharacterCard();
        promptValue = character.prompt || '';
        source = 'character';
      }
    }

    Logger.info(`[CharacterCard API] 返回角色卡 source=${source}`);
    ResponseUtil.success(res, {
      ...result,
      prompt: promptValue,
      _source: source
    });
  } catch (error) {
    Logger.error('获取角色卡失败:', error);
    ResponseUtil.error(res, '获取角色卡失败: ' + error.message, 500);
  }
});

/**
 * 更新玩家角色卡（V3格式）
 * PUT /api/user/character-card
 *
 * 请求体:
 * {
 *   saveId: "string",           // 可选，提供则更新存档级角色卡
 *   characterId: "string",      // 可选，无saveId时更新全局角色
 *   updates: {
 *     name: "...",
 *     core: { ... },
 *     congenital: { ... },       // 修改卦象时自动标记需重推导
 *     observationProtocol: { ... },
 *     birthTime: { ... }         // 修改时自动标记需重排八字
 *   }
 * }
 */
router.put('/', async (req, res) => {
  try {
    const userId = req.userId;
    const { saveId, characterId, updates } = req.body;
    // PC-7：建档第二步标记（前端 savePreset 建档分支置 true）——只供**消费针**如实记录"两写口"，
    // 不参与任何业务逻辑（埋点不是业务；无此标记则视为纯编辑态）。
    const justCreated = req.body.justCreated === true;

    Logger.info('[CharacterCard API] PUT / - userId:', userId, 'saveId:', saveId, 'characterId:', characterId);

    if (!updates || typeof updates !== 'object') {
      return ResponseUtil.error(res, 'updates 参数不能为空', 400);
    }

    let result = null;

    if (saveId) {
      // 更新存档级角色卡
      const save = await UserSave.findOne({ _id: saveId, userId });
      if (!save) {
        return ResponseUtil.error(res, '存档不存在', 404);
      }

      // 确保 data.userCharacter 存在
      if (!save.data) save.data = {};
      if (!save.data.userCharacter) save.data.userCharacter = {};

      const uc = save.data.userCharacter;

      // ★2026-12-25 第1批防串档硬闸（1a）：存档已绑定选定角色时，卡面 PUT 禁止变更其 characterId。
      //   背景：角色页全局保存预设曾自动串写 localStorage 当前档（3516 荒逆被覆盖成李命），
      //   本路由又因 relationshipTags 直写退役只写 characterId/标量/congenital，造出撕裂快照。
      //   档内换角不属于本接口职责；必须在任何字段赋值之前拒绝，确保零部分写入。
      if (characterId && uc.characterId && String(characterId) !== String(uc.characterId)) {
        try {
          probe('存档-换角拦截', `档=${save.name || saveId} 档内角色=${uc.name || '-'} 请求角色id尾=${String(characterId).slice(-6)} 已拒绝`);
        } catch (_) { /* 埋点静默 */ }
        return ResponseUtil.error(res, '该存档已选定其他扮演角色，角色卡保存不能变更存档角色（characterId 不一致）', 409, {
          code: 'SAVE_CHARACTER_MISMATCH',
          expectedCharacterId: String(uc.characterId),
          saveCharacterName: uc.name || ''
        });
      }

      // ★TD-PLAYERGUARD P2-5：**必须在改动之前**采样"该存档副本原本有没有 mingPan 路径"——
      //   下方 `uc.mingPan = uc.mingPan || {}`（`updates.mingPan` / `updates.birthTime` 两分支各一处）
      //   会抢先把空壳建起来 ⇒ 把门若只看当下状态，
      //   永远看不到"缺席"这件事（缺口 N5 就永远不显性·仍是一发"日志说把门了、其实空转"）。
      const panPathExistedAtLoad = !!(uc.mingPan && Object.keys(uc.mingPan).length);

      // 若请求显式指定了 characterId，同步更新存档中的角色引用，
      // 避免观测台/对话通过 characterId 回查时仍拿到旧角色
      if (characterId) {
        uc.characterId = characterId;
      }

      // 增量更新：基础字段
      // PC-1（TD-PLAYERCHAR-PC1·判例③"白名单重建器是字段杀手高发区"）：补势力身份三字段
      // PC-7（TD-PLAYERCHAR-PC7·2026-09-10 施工中发现）：**补 `prompt`**——原白名单缺此字段，
      //   致 `updates.prompt` 被静默丢弃（§二 B1「编辑侧 `if (data.prompt) updates.prompt = ...`」
      //   若不补此处即为**雨落空处**＝又一发「接线了≠接在生产链上」）。实锤：消费针打出 `prompt=无`。
      const scalarFields = ['name', 'title', 'gender', 'age', 'race', 'origin',
                            'cultivation', 'avatar', 'color', 'prompt',
                            'factionId', 'factionRole', 'factionTitle'];
      scalarFields.forEach(field => {
        if (updates[field] !== undefined) {
          // ★UC-ISO-P1：统一走 Mongoose 实例 .set()（对已声明键与 uc[field]=v 等价；
          //   对未声明键 prompt 裸写 uc.prompt 只挂 JS 实例属性不入 _doc 导致不落库，.set() 走内部 setter 真写入）。
          uc.set(field, updates[field]);
        }
      });

      // ★2026-11-17（雷裁·甲-1 派生索引）：relationshipTags 直写分支**退役**——
      //   开场关系只经潜龙珠关系珠派生（M4 写序：珠先写→标签后写·yaobianBeadId 回链·
      //   `routes/qianlong.js:855-885`）；客户端送来的 relationshipTags 在此**不再落库**（防双写分叉）。

      // 增量更新：core
      if (updates.core) {
        uc.core = uc.core || {};
        Object.keys(updates.core).forEach(key => {
          uc.core[key] = updates.core[key];
        });
      }

      // 增量更新：congenital（修改时标记需重推导）
      if (updates.congenital) {
        uc.congenital = uc.congenital || {};
        Object.keys(updates.congenital).forEach(key => {
          uc.congenital[key] = updates.congenital[key];
        });
        uc._needsHexagramDerivation = true;
        Logger.info('[CharacterCard API] congenital 修改，标记 _needsHexagramDerivation=true');
      }

      // 增量更新：observationProtocol
      if (updates.observationProtocol) {
        uc.observationProtocol = uc.observationProtocol || {};
        Object.keys(updates.observationProtocol).forEach(key => {
          uc.observationProtocol[key] = updates.observationProtocol[key];
        });
      }

      // 增量更新：mingPan / birthTime（修改时标记需重排盘）
      if (updates.mingPan) {
        uc.mingPan = uc.mingPan || {};
        // ── ★TD-PLAYERGUARD P2-7（2026-09-11 小地道）：**键级写口**的 R2′（P3 BY-1 收口）──────
        //   改前把客户端 `updates.mingPan` 的**每一个键**原样合并 ⇒ 客户端送 `birthTime: null`/`{}`/
        //   `{year:null}`/字符串 即可让把门走 R2/R2b「原样透传」⇒ 同一次提交的伪造
        //   `bazi`/`daXian`/`daXianConfig` **原样落库**（P3 实测写口 #1/#2 读回库命中）。
        //   ⇒ 合并前先判"能否采纳客户端派生键"：无合法 `birthTime` 时**只落 `birthTime` 本身**。
        //     ★"不写"= DB 既有值一字不动（令 §三 P2-7.2 键级写口形态·完全非破坏）。
        //
        // ── ★TD-PLAYERGUARD **P3-d 补正**（2026-09-11 小天道·读回库实测的残留绕过口）──────────
        //   病灶：原实现用 `selectClientMingPanKeys(updates.mingPan)` —— 判据取自**原始 JSON**；
        //     而把门 `sanitizeUserMingPanAuthority` 读的是**载体上已被 mongoose cast 过的值**。
        //     两者在 `birthTime.year = ''` 上**实测分歧**：`Number('') === 0` 是有限数 ⇒ 选择器判"合法"
        //     ⇒ 7 个受管派生键**全部被合并**；而 mongoose 对声明式 Number 路径把 `''` **cast 成 `null`**
        //     ⇒ 把门回头读到 `year = null` ⇒ 走 R2b′ ⇒ `keyLevelWrite` 又让 `_ignoreClientDerivedKeys`
        //     "只跳过不剔除" ⇒ **伪造四柱 / `daXianConfig.stepYears:999` 原样落库**
        //     （P3-d 读回库：写口 #1 送 `{year:''}` ⇒ HTTP=200 · `four=ZZFAKE… sy=999 dx=1`）。
        //   改法（判据取**载体真状态**，与 BY-4「从真异常的 path 取判据」同一教训）：
        //     ① 客户端送了 `birthTime` ⇒ **先把它落进载体**（令 §三 P2-7.1「只对 `birthTime` 本身透传」）
        //        —— mongoose 在**这一步**完成 cast（声明式路径的 cast 是同步的）；
        //     ② 再用 `acceptedClientMingPanKeys(载体的 mingPan, 客户端 pan)` 决定是否采纳派生键
        //        —— 判据唯一一处（在 `userMingPanGuard` 内），两分支逐字同形（判例⑲）。
        //   ★客户端**没送** `birthTime` ⇒ 一个派生键都不合并（老口径·不扩张 BY-3 的残留键面）。
        if (Object.prototype.hasOwnProperty.call(updates.mingPan, 'birthTime')) {
          uc.mingPan.birthTime = updates.mingPan.birthTime;
        }
        acceptedClientMingPanKeys(uc.mingPan, updates.mingPan).forEach(key => {
          uc.mingPan[key] = updates.mingPan[key];
        });
      }
      if (updates.birthTime) {
        // ★TD-BEADGUARD P2·B1（2026-09-10 小地道·判例㉑「不许按来源打补丁」）：
        //   玩家侧此前**零 birthTime 校验**（NPC 侧早有 `<100万 → 400`）——本处与 NPC 侧
        //   （routes/characters.js POST/PUT）**调用同一处守** `services/birthTimeGuard`，
        //   阈值与文案都只有一个来源。守**先于**赋值 ⇒ 非法值连落库的机会都没有。
        const birthYearErr = checkBirthYear(updates.birthTime);
        if (birthYearErr) {
          return ResponseUtil.error(res, birthYearErr, 400);
        }
        uc.mingPan = uc.mingPan || {};
        uc.mingPan.birthTime = updates.birthTime;
        uc._needsBaziDerivation = true;
        Logger.info('[CharacterCard API] birthTime 修改，标记 _needsBaziDerivation=true');
        // ── TD-BEADGUARD §三：玩家-生辰落档（生产针·守卫**通过后**·用名非ID·条件针·静默）──
        //   条件针=无 birthTime 不记（本块本身即条件）。跨度需 gameTime 才可算 ⇒ 此处如实记「未算」。
        try {
          probe('玩家-生辰落档', `玩家=${uc.name || '未命名'} 生年=${uc.mingPan.birthTime.year} 跨度=≈未算 来源=${justCreated ? '建档' : '编辑'}`);
        } catch (_) { /* 埋点静默 */ }
      }

      // 确保 Schema 版本标记
      uc._schemaVersion = 3;

      // ── PC-1：玩家-势力落档（生产针·编辑写口·存档级角色卡·用名非ID·静默）──
      // 仅在势力身份确有提交时打针（条件针·无态不记）
      if (updates.factionId !== undefined || updates.factionRole !== undefined || updates.factionTitle !== undefined) {
        try {
          const factionName = await resolveFactionNameForProbe(uc.factionId);
          probe('玩家-势力落档', `玩家=${uc.name || '未命名'} 势力=${factionName} 称号=${uc.factionTitle || '无'}`);
        } catch (_) { /* 埋点静默 */ }
      }

      // ── PC-3：玩家-关系落档（生产针·存档级角色卡·用名非ID·静默·条件针）──
      await require('../services/playerRelationService').probeArchive({
        playerName: uc.name, relationshipTags: uc.relationshipTags
      });

      // ── ★TD-PLAYERGUARD P2-5（2026-09-11 小地道）：玩家侧命盘把门（**存档副本**·判例⑯⑲）──
      //   存档副本 `save.data.userCharacter` 是 `UserCharacterDataSchema`（models/userSave.js 原 :164-176·今 :165-177）的 **Mixed 路径**。
      //   ★D4a（`42c3729e`）起 `mingPan` 已在 `UserCharacterDataSchema` 显式声明 Mixed（不再是“未声明”），
      //     但模型 pre-save 不处理客户端派生键/缺席不新建 ⇒ 仍必须在**写口 service 层**显式调同一函数。
      //   ★只在本次请求**确实提交了 mingPan / birthTime** 时把门：否则会把 schema/Mixed 默认态
      //     当成"客户端提交了命盘"，对"生年留空 = 尚未排盘"的角色凭空排盘（与 BEADGUARD 定音冲突）。
      //   ★落法 = 键级原地写（`userMingPanGuard` 内）⇒ `uc.mingPan` 存在时**真落库**（P0 B3-② 实测）；
      //     缺席 ⇒ 打 `PLAYERGUARD-命盘缺席` 针且**不新建**（缺口 N5·定音 6：不声明子 Schema）。
      if (updates.mingPan !== undefined || updates.birthTime !== undefined) {
        // ── ★TD-PLAYERGUARD2 P2-9·A1（2026-09-12 小地道）：**存档副本规范化**销账锚 ──────────────
        //   为哪一项销账：**PLAYERGUARD T-7**（10 份存档副本 `stepYears` `null→100`·八字一字不变）。
        //   雷 2026-09-12 指示：T-7 一类**归统一实测**，但**埋点要先做好**——否则统一实测时打不出锚，
        //   只能靠人眼翻库 = 等于没验。
        //   触发面 = **本处**（`PUT /api/user/character-card` 带 `saveId` 的存档级分支）经把门
        //   **确实改写了**存档副本的 `mingPan`（stepYears 或四柱真有变化）时——幂等重存不打针（零噪音）。
        const _syBefore = uc.mingPan?.daXianConfig?.stepYears;
        const _baziSig = (pan) => ['year', 'month', 'day', 'hour'].map(k => {
          const p = pan?.bazi?.[k];
          return (p && (p.gan || p.zhi)) ? `${p.gan || ''}${p.zhi || ''}` : '—';
        }).join(' ');
        const _baziBefore = _baziSig(uc.mingPan);
        applyUserMingPanAuthority(uc, { where: '存档副本', hadPanPath: panPathExistedAtLoad, keyLevelWrite: true });
        try {
          const _syAfter = uc.mingPan?.daXianConfig?.stepYears;
          const _baziAfter = _baziSig(uc.mingPan);
          if (_syBefore !== _syAfter || _baziBefore !== _baziAfter) {
            probe('PLAYERGUARD2-存档副本规范化',
              `玩家=${uc.name || '未命名'} 存档=${save.name || saveId} stepYears=${_syBefore == null ? 'null' : _syBefore}→${_syAfter == null ? 'null' : _syAfter}`
              + ` 八字=${_baziBefore === _baziAfter ? '未变' : _baziBefore + '→' + _baziAfter}`);
          }
        } catch (_) { /* 埋点静默（只包埋点本身） */ }
      }

      // 标记 data 已修改（Mixed 类型需要手动标记）
      save.markModified('data');
      // ★UC-ISO-P1：prompt 为未声明路径，显式标记精确路径确保子文档随 save 真实写入 MongoDB（真库 C-4d 读回验证）
      if (updates.prompt !== undefined) save.markModified('data.userCharacter.prompt');
      await save.save();

      result = uc;
    } else {
      // 更新全局角色模板
      // ★TD-20261228-UC-ISO-P0：禁止未指定 characterId 时默认改全局 isActive 模板（防误改当前激活角色）——
      //   更新全局模板必须显式指定要改哪个 UC（前端 savePreset 本就一直传 characterId）。
      if (!characterId) {
        return ResponseUtil.error(res, '请指定要更新的角色模板 characterId', 400);
      }
      const targetId = characterId;
      if (!targetId) {
        return ResponseUtil.error(res, '未找到要更新的角色', 404);
      }

      const character = await UserCharacter.findOne({ _id: targetId, userId });
      if (!character) {
        return ResponseUtil.error(res, '角色不存在', 404);
      }

      // 增量更新：基础字段
      // PC-1（判例③）：全局角色模板同样补势力身份三字段（与存档级分支对齐）
      // PC-7（2026-09-10）：同补 `prompt`（同上·两分支口径必须一致）
      const scalarFields = ['name', 'title', 'gender', 'age', 'race', 'origin',
                            'cultivation', 'avatar', 'color', 'prompt',
                            'factionId', 'factionRole', 'factionTitle'];
      scalarFields.forEach(field => {
        if (updates[field] !== undefined) {
          character[field] = updates[field];
        }
      });

      // ★2026-11-17（雷裁·甲-1 派生索引）：relationshipTags 直写分支**退役**（同存档级分支·
      //   开场关系只经潜龙珠关系珠派生·M4 写序·防双写分叉）。

      // 增量更新：core
      if (updates.core) {
        character.core = character.core || {};
        Object.keys(updates.core).forEach(key => {
          character.core[key] = updates.core[key];
        });
      }

      // 增量更新：congenital（修改时标记需重推导）
      if (updates.congenital) {
        character.congenital = character.congenital || {};
        Object.keys(updates.congenital).forEach(key => {
          character.congenital[key] = updates.congenital[key];
        });
        character._needsHexagramDerivation = true;
        Logger.info('[CharacterCard API] congenital 修改，标记 _needsHexagramDerivation=true');
      }

      // 增量更新：observationProtocol
      if (updates.observationProtocol) {
        character.observationProtocol = character.observationProtocol || {};
        Object.keys(updates.observationProtocol).forEach(key => {
          character.observationProtocol[key] = updates.observationProtocol[key];
        });
      }

      // 增量更新：mingPan / birthTime（修改时标记需重排盘）
      if (updates.mingPan) {
        character.mingPan = character.mingPan || {};
        // ★TD-PLAYERGUARD P2-7：**键级写口**的 R2′（与存档级分支逐字同形·判例⑲「两分支口径必须一致」）
        //   （`birthTime` 送 `'x'`/`{year:'abc'}` 这类**转型失败**由本路由 catch 的
        //    `checkBirthTimeCastError` 翻译成 400 —— 见文件底部 catch，P3 BY-4。）
        // ★TD-PLAYERGUARD P3-d 补正（2026-09-11 小天道）：判据取**载体上已 cast 的 `birthTime`**
        //   （与上一分支逐字同形）。详见存档级分支的长注释 —— 病灶 = 选择器读原始 JSON 而把门读 cast 后值，
        //   在 `birthTime.year = ''` 上分歧 ⇒ 伪造派生键原样落库（写口 #1 实测）。
        if (Object.prototype.hasOwnProperty.call(updates.mingPan, 'birthTime')) {
          character.mingPan.birthTime = updates.mingPan.birthTime;
        }
        acceptedClientMingPanKeys(character.mingPan, updates.mingPan).forEach(key => {
          character.mingPan[key] = updates.mingPan[key];
        });
      }
      if (updates.birthTime) {
        // ★TD-BEADGUARD P2·B1：与存档级分支 / NPC 侧**同一处守**（见上方注释与 services/birthTimeGuard）
        const birthYearErr = checkBirthYear(updates.birthTime);
        if (birthYearErr) {
          return ResponseUtil.error(res, birthYearErr, 400);
        }
        character.mingPan = character.mingPan || {};
        character.mingPan.birthTime = updates.birthTime;
        character._needsBaziDerivation = true;
        Logger.info('[CharacterCard API] birthTime 修改，标记 _needsBaziDerivation=true');
        // ── TD-BEADGUARD §三：玩家-生辰落档（生产针·全局模板分支·用名非ID·条件针·静默）──
        try {
          probe('玩家-生辰落档', `玩家=${character.name || '未命名'} 生年=${character.mingPan.birthTime.year} 跨度=≈未算 来源=${justCreated ? '建档' : '编辑'}`);
        } catch (_) { /* 埋点静默 */ }
      }

      // acquiredObservation 为只读字段，不接受 PUT 修改（由 track-decision 接口更新）
      // 此处不处理 updates.acquiredObservation

      // ── PC-1：玩家-势力落档（生产针·编辑写口·全局角色模板·用名非ID·静默）──
      if (updates.factionId !== undefined || updates.factionRole !== undefined || updates.factionTitle !== undefined) {
        try {
          const factionName = await resolveFactionNameForProbe(character.factionId);
          probe('玩家-势力落档', `玩家=${character.name || '未命名'} 势力=${factionName} 称号=${character.factionTitle || '无'}`);
        } catch (_) { /* 埋点静默 */ }
      }

      // ── PC-3：玩家-关系落档（生产针·全局角色模板·用名非ID·静默·条件针）──
      await require('../services/playerRelationService').probeArchive({
        playerName: character.name, relationshipTags: character.relationshipTags
      });

      // ── ★TD-PLAYERGUARD P2-5：玩家侧命盘把门（**全局模板**分支）──
      //   本分支末尾 `character.save()` 会过 `models/userCharacter.js` pre-save 钩子（同一实现），
      //   此处**显式再调一次**是为满足判例⑲「两分支口径必须一致」：一旦将来全局分支改成
      //   `findOneAndUpdate`（钩子失效）或钩子的触发条件被调整，全局写口**不会静默失去把门**。
      //   把门幂等（同值不打针·不重复改写）⇒ 双调零副作用。
      if (updates.mingPan !== undefined || updates.birthTime !== undefined) {
        applyUserMingPanAuthority(character, { where: '全局模板', keyLevelWrite: true });
      }

      await character.save();

      // ── PC-7：玩家-建档-收（**消费针**·第[2]步写口命中处·用名非ID·静默·无条件打）──
      // 语义：`user-character.html` 建档是**两步写**——[1] POST /api/user-characters 落角色 →  [2] 本口落 core/prompt。
      //   第[2]步是"哑弹"的兜底（本口无 Joi·按 Object.keys 增量透传）：一旦它没被调到，
      //   core/prompt 就一个字都不落库。故本针**消费侧**验证两写口真贯通（消费针=验证"写了≠被消费"）。
      // `两写口` 由前端 savePreset 建档分支显式标记（body.justCreated）——**不硬编码**：
      //   纯编辑态并无 POST，硬写「POST+PUT」会在日志里说谎。
      // core/prompt 记**落定后的结果态**（有/无），才是"是否真贯通"的证据。
      try {
        const hasCore = countNonEmptyCoreFields(character.core) > 0;
        const hasPrompt = !!(character.prompt && String(character.prompt).trim() !== '');
        probe('玩家-建档-收', `玩家=${character.name || '未命名'} `
          + `两写口=${justCreated ? 'POST+PUT' : '仅PUT'} core=${hasCore ? '有' : '无'} prompt=${hasPrompt ? '有' : '无'}`);
      } catch (_) { /* 埋点静默 */ }

      // ★UC-ISO P1 第2批：toCharacterCard() 不含 prompt，显式带上落库后的 prompt，与存档分支响应对齐
      result = { ...character.toCharacterCard(), prompt: (character.prompt !== undefined && character.prompt !== null) ? character.prompt : '' };
    }

    ResponseUtil.success(res, result, '角色卡更新成功');
  } catch (error) {
    // ── ★TD-PLAYERGUARD P2-7.6（2026-09-11 小地道·P3 `BY-4`）：CastError ⇒ **400 而非 500** ─────
    //   病灶（P3 实测）：`updates.mingPan.birthTime = "x"` / `{year:'abc'}` 在 `save()` 抛
    //   `ValidationError: Cast to Object/Number failed` ⇒ 本 catch 兜成 **HTTP 500**（客户端可控的转型
    //   失败被报成服务端故障·`isStaleSaveResponse` 只认 404 ⇒ 玩家看不懂）。
    //   ⇒ **只**把「路径在 `mingPan.birthTime` 上的 CastError」翻译为 400（文案取自 `birthTimeGuard` 唯 400 面）。
    //     ★其它字段的 CastError / 其它异常**一律维持 500**（不扩张判据面）。
    //     ★**绝不含** `checkBirthYear`：不判年下限（红线 1·真库 10 份档 `year = 1` 必须照常通过）。
    const castErr = checkBirthTimeCastError(error);
    if (castErr) {
      Logger.warn('[CharacterCard API] mingPan.birthTime 转型失败 ⇒ 400:', castErr);
      return ResponseUtil.error(res, castErr, 400);
    }
    Logger.error('更新角色卡失败:', error);
    ResponseUtil.error(res, '更新角色卡失败: ' + error.message, 500);
  }
});

module.exports = router;
