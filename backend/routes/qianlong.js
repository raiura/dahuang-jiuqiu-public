/**
 * TD-QIANLONG-A V5：潜龙珠出生档案路由（2026-08-31）
 *
 * ⚠️ 命名辨析（M7·离昭候裁存照）：本文件 GET /:id/relationships=「结构面」——
 * 关系标签索引（tag/targetCharId/detail/yaobianBeadId）+ 爻变珠展开摘要；
 * characters.js GET /:id/relationship-profile=「玩家关系面」——flags/resonance/proximity（ACT-C 现役）。
 * 两口语义分流互不替代：结构面答「她与谁有旧」，玩家关系面答「她与玩家此刻何缘」。
 *
 * 标签双向回填写序（M4·Mongo 无跨文档事务）：珠先写（record 拿 entryId）→ 标签后写（$push/$set）→
 * 标签写失败 Logger.error（非阻塞）→ GET /relationships 幂等重建兜底（按 yaobian 珠补视图·不回写）。
 *
 * 存档隔离（M3 铁律）：全部端点 saveId 必带（GET/relationships=query·POST/PUT=schema required）。
 *
 * ★TD-PLAYERGUARD2（2026-09-12 小地道）：**owner 解析单入口**（P2-2）+ **标签写按 ownerType 落对集合**（P2-3）。
 *   改前：本文件 **4 处** `Character.findById` 写死 `characters` 集合 ⇒ 玩家角色（`UserCharacter._id`）
 *   **必 404** ⇒ 玩家珠"存得进、无人读"。
 *   改后：**唯一一处** `loadOwner(req,res)` → `services/ownerResolver.resolveOwner`（两表分流只在那里面发生）；
 *   `ownerType` 由客户端显式携带（缺省 `'character'`·H-1），本文件**不做**任何"按来源分支"。
 *
 * ★TD-PLAYERGUARD2 P2-10（2026-09-12 雷定音 **B·两侧一起加**）：本路由族**补鉴权**（`qianlongAuthGuard`）。
 *   改前：本文件被挂在 `/api/characters`（NPC 侧）与 `/api/user-characters`（玩家侧）两个前缀上，
 *   两处均为 `optionalAuth` ⇒ **不带 token 即可读写**。玩家前缀落在"玩家自己的角色"命名空间里
 *   （该前缀其余路由全部 `verifyToken`）⇒ 净新增了一个**匿名可读写的玩家数据面**
 *   （P3 反核实测：匿名 `POST …/qianlong/regenerate` ⇒ 200·created=3）。
 *   改后：**7 端点统一**经 `qianlongAuthGuard` —— ① 两侧都要求登录（`verifyToken`·无 token ⇒ 401）；
 *   ② **玩家维度**（`ownerType=playerCharacter` **或** 请求落在 `/api/user-characters` 前缀）加**属主校验**
 *   （`UserCharacter.userId === req.userId`，不符 ⇒ **404**「玩家角色不存在」——★与真实不存在**同一句话**，
 *   不泄漏存在性；选 404 而非 403 的理由：玩家命名空间既有 `routes/userCharacters.js` **全部**用
 *   `{_id, userId}` 查询 + 404「角色不存在」，403 会是该命名空间里唯一的例外，且等于向枚举者确认"此 id 存在"）。
 *   ★**NPC 维度无属主校验**（`Character` 无 `userId`·只有 `gameId`）⇒ 残留面 = **登录用户可读写他人世界的
 *   NPC 珠**（本批**不做**·定音边界·已在施工回执「残留面」写明）。
 *
 * ★TD-PLAYERGUARD2 P2-15（2026-09-12 小地道·雷定音「**标记玩家专属** + **扩到写路径**」）：
 *   · **① 玩家专属**：`verifySave` 的核验条件加 `owner.ownerType === 'playerCharacter'` —— **NPC 维度
 *     **不参与**核验 ⇒ NPC 侧恢复 **绝对零变化**（H-1 由"合法态零变化"升级；P2-14 实测残留的
 *     6 格"无-gameId-NPC + 标记载荷"就此归零）。
 *   · **② 扩到写路径**：本批初衷是"**不给幻影档写东西**"，P2-14 只堵了**读面**。⇒ 四条**接受 `saveId`
 *     的写路径**（`POST /:id/qianlong`、`PUT /:id/qianlong/:beadId`、`POST /:id/qianlong/regenerate`、
 *     `POST /:id/qianlong/sync-template`）同样经 `runVerifySave`（**单入口**·判例㉑），且**先核验、
 *     后写**；不合规 ⇒ **400 + (ii) 文案**，**一颗珠都不落库**（判例⑯：接线了≠接在生产链上）。
 *   · **③ 缺省零回归**（判例㉓）：标记缺省/假值 ⇒ 四个写端点与改前**逐字相同**（NPC 入口不送标记）。
 *   · 标记的通道：读路径在 **query**（P2-14），写路径亦在 **query**（`?verifySave=1`）——与三个 GET
 *     **同通道**；理由见 `public/js/qianlong-editor/api.js:writeQuery` 注（`stripUnknown` + `min(2)`）。
 */
const express = require('express');
const router = express.Router();
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const authMiddleware = require('../middleware/auth');
const { validateBody } = require('../middleware/validator');
const { qianlongSchemas } = require('../validators');
const { Character, ChronicleV2, UserSave, UserCharacter } = require('../models');
const QianlongService = require('../services/qianlongService');
const ChronicleService = require('../services/chronicleService');
const ownerResolver = require('../services/ownerResolver');
const rosterFacts = require('../services/rosterFactsService');
const entityRefResolver = require('../services/entityRefResolver');   // ★TD-20261117-ENTITYREF 件A：target 侧唯一入口
const relationshipPairViewService = require('../services/relationshipPairViewService');   // ★TD-20261124-RELIDPAIR-VIEW：只读关系对投影
// ★C-2（TD-DEADBUCKET-2）：**后端分数轴**（含月/日/辰小数）——越界判据用它（理由见 `outOfRangeWarning`）
const { toTotalYears, HOST_SPAN_YEARS, HOST_LAYER_TYPES, DRILL_CHAIN_BY_LAYER, DRILL_SEG_COUNT, hostSpanYears } = require('../config/time-hierarchy');

/** 埋点（失败静默——埋点不是业务） */
function safeProbe(point, message) {
  try { require('../utils/probeLogger').probe(point, message); } catch (_) { /* 静默 */ }
}

/**
 * ★TD-20260928-ACTORS（N-2d·§三.3 埋点·雷特意交代）：`S52-世界涉人`——世界事件珠写口**成功之后**的带量针。
 *   · 针文与 `S51-模板写` 族同形：`档=…<尾6> 珠=<entryId 尾6> 涉人=<N> 名字=甲、乙`；
 *   · ★**带量恒打**（`N=0` 也打 ⇒ 空态可见）；★**用名非 ID**（判定源用 id 是"结构"，探针输出仍用名）；
 *   · `N>0` 才发取名查询（`N=0` 零额外查询）；
 *   · ★**写失败天然不打**（两处调用点都在 `record`/`updateOne` **成功之后**、try 内）；
 *   · ★针名**独立**（勿蹭 `潜龙-大势-编辑` 的计数断言·P1 §六-4-11）。
 * @param {string} saveId 存档 id（针文取尾 6 位）
 * @param {object} bead 落库后的珠（POST=record 回执文档/PUT=读回 lean 文档）
 */
async function probeWorldActors(saveId, bead) {
  try {
    const ids = Array.isArray(bead && bead.eventActorIds) ? bead.eventActorIds.map(String) : [];
    let names = '（无）';
    if (ids.length && Character && typeof Character.find === 'function') {
      const chars = await Character.find({ _id: { $in: ids } }).select('name characterName').lean();
      const byId = new Map((chars || []).filter(Boolean).map((c) => [String(c._id), String(c.characterName || c.name || '')]));
      names = ids.map((id) => byId.get(id) || '（未知名）').join('、') || '（无）';
    }
    safeProbe('S52-世界涉人', `档=…${String(saveId).slice(-6)} 珠=${String(bead && bead.entryId).slice(-6)} 涉人=${ids.length} 名字=${names}`);
  } catch (_) { /* 埋点静默 */ }
}

/** ownerType 入参取法（body 优先 · 其次 query）；缺省 `'character'`（H-1·判例㉓） */
function ownerTypeRaw(req) {
  if (req.body && req.body.ownerType !== undefined) return req.body.ownerType;
  return req.query.ownerType;
}

/** ownerType 非法文案（**唯一一处**·`qianlongAuthGuard` 与 `loadOwner` 共用·判例㉒「归因必须明确」）
 *  ★TD-FACTIONREL-TL3（令 §三-2）：文案含 faction；PUT 端点与 drill-path 端点的手写副本已归一到本函数。
 *  ★TD-FACTIONREL-TL4（令 §三 TL-4a + P1 §二-5）：文案追加 world（天下大势哨兵归属·四值口径）。
 *  ★TD-20261108-YINGWU-Y2（件① D1·令 §一 D1）：文案追加 object（应物·五值口径）。
 *    锚已同批收紧到五值全串（`qianlong-world-editor.test.js:469/472/476` + `qianlong-faction-editor.test.js:254/259`）
 *    ——改前只断四值，而 `|world` 是 `|world|object` 的子串 ⇒ 文案漏 object 也不红（"锚不红"）。 */
function invalidOwnerTypeMessage(raw) {
  return `ownerType 非法：${String(raw)}（仅支持 character|playerCharacter|faction|world|object·缺省 character）`;
}

/**
 * ★TD-FACTIONREL-TL3（2026-09-18 小地道·令 §九.2-③ 定夺）：势力 + 哨兵档的**写面收口**（判据唯一一处）。
 * ★TL-6（W2·雷 2026-09-19 T2 定音「**渐进改道**·次序 sync-template → regenerate → POST/PUT」）：
 *   faction/world 模板写自此**合法**（模板层已开通·B 案哨兵档同构复用）——已翻端点在
 *   `TEMPLATE_WRITE_FLIPPED` 登记；**未登记端点继续 400 护栏**（fail-closed·新写口默认闸住）。
 *   角色侧（character/playerCharacter）本就不闸 ⇒ 行为逐字不变（角色侧机制一字不动）。
 * ★TD-FACTIONREL-TL4（令 §九.2-① 定夺 **A 案·文案参数化**）：world 同文族（判例㉒ 归因诚实）。
 * @param {String} endpoint - 调用端点标识（'post'|'put'|'regenerate'·未传=按未翻处理）
 * @returns {String|null} 违规文案 / null（合法）
 */
// ★TL-6（T2 渐进改道登记表）：sync-template 的闸是「同步目标须真实档」（`TEMPLATE_SAVE_ID` 真实档闸（原 :1268）·与哨兵写闸不同族·原样保留）
const TEMPLATE_WRITE_FLIPPED = new Set(['post', 'put', 'regenerate']);
function templateSaveViolation(ownerType, saveId, endpoint) {
  if (saveId !== QianlongService.TEMPLATE_SAVE_ID) return null;
  const t = ownerResolver.normalizeOwnerType(ownerType);
  if (t !== ownerResolver.OWNER_TYPE_FACTION && t !== ownerResolver.OWNER_TYPE_WORLD) return null;   // 角色侧逐字不变
  if (endpoint && TEMPLATE_WRITE_FLIPPED.has(endpoint)) return null;   // ★TL-6：已翻分流（faction/world 模板写合法）
  if (t === ownerResolver.OWNER_TYPE_FACTION) {
    return '势力潜龙珠无模板层（TL-6）——请带真实存档 saveId';
  }
  // ★TD-FACTIONREL-TL4：天下大势潜龙珠无模板层（Q-5 定音·模板层归 TL-6）
  return '天下大势潜龙珠无模板层（TL-6）——请带真实存档 saveId';
}

/**
 * ★TL-6（W2·T2）：faction/world **模板态**分流的时间锚解析（照角色哨兵旁路 `TEMPLATE_SAVE_ID` 分流（原 :1199-1226）先形——
 *   角色块零改动故单列本 helper；E5 修订同构：缺省锚=calendar.startTime「作品级常量·钟不随档摆」；
 *   referenceSaveId=编辑器显式工具，失效→回落历法起点并留痕）。
 * @returns {Promise<{tplGameId: String|null, tplGameTime: Object|null, refFallback: String|null}>}
 */
async function resolveTemplateAnchor({ ownerDocGameId, referenceSaveId, bodyGameId }) {
  let refSave = null;
  let refFallback = null;
  if (referenceSaveId) {
    refSave = await UserSave.findById(referenceSaveId).select('gameId data.worldState.gameTime').lean();
    if (!refSave) refFallback = referenceSaveId;   // 失效参照档→回落历法起点（留痕）
  }
  // ★gameId 回落序照角色旁路先形（`tplGameId` 回落（原 :1211））：owner 文档 → 请求 body → 参照档
  const tplGameId = ownerDocGameId || bodyGameId || refSave?.gameId || null;
  let tplGameTime = refSave?.data?.worldState?.gameTime || null;
  if (!tplGameTime) {
    const TimeEngine = require('../services/timeEngine');
    const calendar = await TimeEngine.getCalendar(tplGameId);
    tplGameTime = calendar?.startTime || null;
    if (!refSave && referenceSaveId && !refFallback) refFallback = referenceSaveId;
  }
  return { tplGameId, tplGameTime, refFallback };
}

/** ★TL-6（W2·令 §四「针文带量」）：owner 模板层珠总数（S51-模板写 faction/world 支对账量·失败回落 '?'） */
async function templateBeadCount({ gameId, ownerType, ownerId }) {
  try {
    return await ChronicleV2.countDocuments({ gameId, saveId: QianlongService.TEMPLATE_SAVE_ID, ownerType, ownerId, qianlong: true });
  } catch (_) { return '?'; }
}

/**
 * 玩家角色不存在文案（**唯一一处**）——★**属主不符**与**真不存在**共用同一句话
 * （P2-10：不泄漏存在性 ⇒ 攻击者无法用 404/403 的差异枚举出"哪些 UC id 真实存在"）。
 */
function playerOwnerNotFoundMessage(ownerId) {
  return `玩家角色不存在：${ownerId}（ownerType=playerCharacter ⇒ 查 usercharacters 集合）`;
}

/**
 * ★P2-10（雷 2026-09-12 定音 **B·两侧一起加**）：潜龙珠路由族的**鉴权 + 玩家维度属主校验**。
 *
 * ── 为什么是"一个守卫"而不是"每个端点各加一段"（判例㉑ 对称性）────────────────────
 *   7 个端点（`GET/POST /:id/qianlong`、`PUT /:id/qianlong/:beadId`、`GET /:id/qianlong/drill-path`、
 *   `POST /:id/qianlong/{regenerate,sync-template}`、`GET /:id/relationships`）**共用同一段**守卫
 *   （`qianlongAuthGuard` 作为**路由级**中间件逐端点挂·见下方挂点注），**不**在端点内部各写一遍。
 *
 * ── 三态（本批实测锚）────────────────────────────────────────────────────────────
 *   ① 无 token / 坏 token ⇒ **401**（文案由 `middleware/auth.verifyToken` 统一给出：未提供/格式错误/
 *      已过期/无效/认证失败——**两侧同档**·NPC 侧与玩家侧一起加）；
 *   ② 玩家维度 + 属主不符 ⇒ **404**「玩家角色不存在」（与真不存在**逐字一致**·不泄漏存在性）；
 *   ③ 正确 token ⇒ `next()`（下游行为**零变化**）。
 *
 * ── 玩家维度怎么判（两个信号·都为真才收口到"玩家"）─────────────────────────────────
 *   · **语义信号**：`ownerType=playerCharacter`（管理面显式指定·`/api/characters/:UC/qianlong?ownerType=…`
 *     这条**等价路径**也归此列——P3 反核的匿名面正是它，两个前缀**同一姿态**才对称）；
 *   · **命名空间信号**：请求落在 `/api/user-characters` 前缀（`req.baseUrl`）——该前缀的契约就是
 *     "玩家自己的角色"（id 恒为 `UserCharacter._id`）。
 *     ★**实测口径**（2026-09-12·本轮靶 T17 抓获并修正）：`req.baseUrl` 只在**路由级中间件**里等于
 *     **干净的挂载前缀**；在 `router.use` 层里它等于"挂载前缀 + 本层匹配路径"（含 `/:id/qianlong`）
 *     ⇒ 该信号会恒 false = **死代码**（他人 token 静默放行 ⇒ 200）。故本守卫必须逐端点挂。
 *     ★**二次实测口径**（2026-09-12·P3-d 小天道·靶 T18）：挂载匹配**大小写不敏感** ⇒ 信号比较也必须
 *     大小写不敏感（否则 `/api/USER-CHARACTERS/…` 这一变体同样使信号失效 ⇒ 他人 token 200）。
 *   ★**NPC 维度**（`ownerType` 缺省 `character` 且走 `/api/characters`）**只要求登录**，不做属主校验
 *     （`Character` 无 `userId`·只有 `gameId` ⇒ 需经 `Game` 反查属主，**本批不做**·登记为残留面）。
 */
function qianlongAuthGuard(req, res, next) {
  // ① 两侧一起加：要求登录（复用全仓统一的 verifyToken 三态文案）
  authMiddleware.verifyToken(req, res, () => {
    // ② ownerType 白名单先于属主校验——否则 `ownerType=player` 这类非法入参会先落 404（语义漂移）
    const raw = ownerTypeRaw(req);
    if (!ownerResolver.isKnownOwnerType(raw)) {
      return ResponseUtil.error(res, invalidOwnerTypeMessage(raw), 400);
    }
    const ownerType = ownerResolver.normalizeOwnerType(raw);
    // ★P3-d（2026-09-12 小天道）：信号必须与 Express 的**挂载匹配口径**一致——挂载匹配默认 **大小写不敏感**
    //   （`caseSensitive:false`）⇒ `/api/USER-CHARACTERS/<UC>/qianlong` 落在**同一个挂载**上（实测），
    //   若信号按大小写敏感比较，该变体就是"看起来接线、实际恒 false"的**可绕过信号**（实测：他人 token +
    //   不带 ownerType ⇒ 200，顺着缺省 `character` 读到另一套载体）。故此处 `.toLowerCase()` 同口径。
    const playerNamespace = String(req.baseUrl || '').replace(/\/+$/, '').toLowerCase().endsWith('/user-characters');
    if (ownerType !== ownerResolver.OWNER_TYPE_PLAYER_CHARACTER && !playerNamespace) return next();
    // ③ 玩家维度属主校验（★ownerId 先落到局部变量：`use` 层结束后 `req.params` 会被 Express 还原）
    const ownerId = String(req.params.id || '');
    UserCharacter.findById(ownerId).select('userId').lean()
      .then((uc) => {
        if (!uc || String(uc.userId) !== String(req.userId)) {
          return ResponseUtil.error(res, playerOwnerNotFoundMessage(ownerId), 404);
        }
        next();
      })
      .catch((err) => {
        // 查询异常（连接/驱动）⇒ 也按"不存在"处理：宁可 404，不可放行（fail-closed）
        Logger.error('[QianlongRoute] 属主校验异常（fail-closed ⇒ 404·不泄漏存在性）:', err.message);
        return ResponseUtil.error(res, playerOwnerNotFoundMessage(ownerId), 404);
      });
  });
}

/**
 * ★P2-10 挂点（**逐端点**·7 处·`router.use` 不可用——实测见下）：
 *   ★**为什么不用 `router.use('/:id/qianlong', …)`**（2026-09-12 实测·`tmp-p210-debug-baseurl.js`）：
 *     在 **`use` 层**内，Express 的 `req.baseUrl` = **挂载前缀 + 本层匹配到的路径**
 *     （实测 `/api/user-characters` 挂载 + `/:id/qianlong` 层 ⇒ `req.baseUrl = '/api/user-characters/xyz/qianlong'`）
 *     ⇒ `endsWith('/user-characters')` **恒 false** ⇒ "命名空间信号"会变成**死代码**
 *     （本轮靶 T17 抓获：玩家前缀**不带 `ownerType`** 时守卫静默放行 ⇒ 他人 token 拿到 200）。
 *   在**路由层（route layer）**的中间件里，`req.baseUrl` = **干净的挂载前缀**
 *     （实测 `/api/user-characters`；`tmp-p210-debug-baseurl2.js`）⇒ 逐端点挂载是**唯一**能拿到该信号的位置。
 *   ★附带好处：只在本族**已匹配**的路径上生效 ⇒ 不会吞掉 `/active`、`/preview` 等后挂路由的路径。
 */

/**
 * ★TD-20261108-YINGWU-Y2（件②·A 案·令 §2.2）：**应物 gameId 桥**（唯一一处）。
 *
 * 应物按 book 隔离（`Object` 联合唯一索引 `{gameId, objectId}`），而珠串一律按档隔离
 * ⇒ object 维度的 owner 解析**必须**先拿到 gameId。取法优先级（令文钉死，不许各端点自排）：
 *   ① `req.query.gameId`（显式书号最权威）
 *   ② `saveId → UserSave.gameId`（P1：GET/POST/PUT/sync-template/relationships/gaps 均带 saveId）
 *   ③ `req.body.gameId`（仅 regenerate 声明了；其余会被 Joi 剥，故列**末位**、不强求）
 *
 * ★三源皆无 ⇒ 返回 `null`（**调用方转 400 缺书号**——缺参 ≠ 查无，令 §2.2 要求两种失败语义分开）；
 *   ★缺参形态（`'undefined'`/`'null'`/空串/非法）按**缺参**处理（`isUsableId` 唯一判据·不得进 findById）。
 *
 * @returns {Promise<String|null>}
 */
async function resolveObjectGameId(req) {
  const qGame = req.query && req.query.gameId;
  if (isUsableId(qGame)) return String(qGame).trim();
  const saveId = (req.body && req.body.saveId) || (req.query && req.query.saveId);
  if (isUsableId(saveId)) {
    const save = await UserSave.findById(saveId).select('gameId').lean();
    if (save && save.gameId) return String(save.gameId);
  }
  const bGame = req.body && req.body.gameId;
  if (isUsableId(bGame)) return String(bGame).trim();
  return null;
}

/**
 * ★P2-2：owner 解析**路由侧唯一包装**——解析失败 ⇒ **404 + 明确文案**（不静默返回空串）。
 * ★TD-20261108-YINGWU-Y2（A 案）：object 维度在此**先过 gameId 桥**——缺书号 ⇒ 400（不是 404）；
 *   查无该 book 的该 objectId ⇒ 404「应物不存在」（不再复用「角色不存在」文案）。
 *   非 object 四值：**一个字节都不多查库**（不进 gameId 桥）⇒ 行为逐字不变。
 * @returns {Promise<{ownerType,ownerId,doc,name,collection}|null>} null = 已写响应（调用方直接 return）
 */
async function loadOwner(req, res, { lean = false } = {}) {
  const raw = ownerTypeRaw(req);
  if (!ownerResolver.isKnownOwnerType(raw)) {
    ResponseUtil.error(res, invalidOwnerTypeMessage(raw), 400);
    return null;
  }
  const ownerType = ownerResolver.normalizeOwnerType(raw);
  const ownerId = String(req.params.id || '');
  // ★Y-2（令 §2.2）：object 的 gameId 桥（失败语义分开：缺书号 400 / 查无 404）
  let objectGameId = null;
  if (ownerType === ownerResolver.OWNER_TYPE_OBJECT) {
    objectGameId = await resolveObjectGameId(req);
    if (!objectGameId) {
      ResponseUtil.error(res, '应物缺书号（gameId）：请带 gameId 或可解析的 saveId', 400);
      return null;
    }
  }
  const owner = await ownerResolver.resolveOwner({ ownerType, ownerId, gameId: objectGameId, lean });
  if (!owner) {
    ResponseUtil.error(res, ownerType === ownerResolver.OWNER_TYPE_PLAYER_CHARACTER
      ? playerOwnerNotFoundMessage(ownerId)
      // ★TD-FACTIONREL-TL3（令 §九.2-④）：faction 查无 ⇒「势力不存在」——玩家/NPC 文案逐字不动（判例㉒ 归因诚实）
      // ★TD-FACTIONREL-TL4（P1 §二-6）：world 合成支只有 `id !== 'world'` 才走到这里 ⇒ 哨兵措辞
      : (ownerType === ownerResolver.OWNER_TYPE_FACTION
        ? `势力不存在：${ownerId}`
        : (ownerType === ownerResolver.OWNER_TYPE_WORLD
          ? `天下大势为哨兵归属——ownerId 恒 'world'（收到：${ownerId}）`
          // ★TD-20261108-YINGWU-Y2：object 查无 ⇒ 专属文案（不复用「角色不存在」）
          : (ownerType === ownerResolver.OWNER_TYPE_OBJECT
            ? `应物不存在：${ownerId}（gameId=${objectGameId}）`
            : `角色不存在：${ownerId}`))), 404);
    return null;
  }
  return owner;
}

/**
 * ★P2-12（2026-09-12 小地道·雷实测抓获「gameId 缺失」）：**缺参 id 形态判据**。
 *
 * 判例㉒（归因诚实·不许说谎报）：`'undefined'` / `'null'` / 空串 / 明显非法形态**不是 id**——
 * 改前 `gameIdOf` 把字符串 `'undefined'` 当**真 saveId** 拿去 `UserSave.findById('undefined')`
 * ⇒ 查不到 ⇒ 返回 null ⇒ 落到「gameId 缺失（角色文档与请求均未带）」分支 = **错误归因**
 * （真实原因是"没有可用的 saveId"，不是"角色文档缺 gameId"）。
 * ⇒ 本函数是**唯一一处**"这个值能不能当 id 用"的判据；缺参形态一律按**缺参**处理，**不得**进 findById。
 */
const PLACEHOLDER_IDS = ['undefined', 'null', 'nan', 'false'];   // `String(undefined)` 一族（前端拼串产物）
function isUsableId(v) {
  if (v === undefined || v === null) return false;
  const s = String(v).trim();
  if (!s) return false;
  if (PLACEHOLDER_IDS.includes(s.toLowerCase())) return false;
  if (/^[[{]/.test(s)) return false;                              // '{...}' / '[...]' 一类非法形态
  return true;
}

/**
 * ★P2-14·D-1（2026-09-12 小地道·雷定音「D-1 走显式标记」）：**`verifySave` 显式标记**（**唯一一处**判据）。
 *
 * 病灶（P3-f 轻量复核 §1.4 抓获·由 P2-12「总是带 gameId」**由不可达变可达**）：
 *   `saveId` 形态合法**但档不存在**（或该档无 `gameId`）∧ 请求**带了 `gameId`**
 *   ⇒ `gameIdOf` 的"请求 gameId"短路先返回 ⇒ 查询以不存在的 `saveId` 执行 ⇒ **200 + 空珠串**
 *   （改前该形态是**响亮的 400**）⇒ = 把"这档不存在"说成"这档没珠"（判例㉒ 说谎报）。
 *
 * 语义（**逐字**）：**`verifySave` 为真 = 「本次请求声称 `saveId` 是一个真实存档，请就此核验」**。
 *   · 为真时：`saveId` 可用**且不是合法伪档 id**（见 `isLocalPseudoSaveId`）⇒ 先查 `UserSave`：
 *     查不到 / 该档无 `gameId` ⇒ 归因 `save-unresolved` ⇒ **响亮 400 + (ii) 文案**；
 *   · **缺省（不带）⇒ 一字不改的旧行为**（判例㉓「默认值就是契约」）：既有调用点
 *     （`save_local_*` / `'default'` / `TEMPLATE_SAVE_ID` 等仓内合法伪档 id、兄弟路由、旧前端）
 *     **一律不受影响** —— 标记是**显式 opt-in**，不是"永久收紧"。
 *   · `query` 与 `body` 同口径取（body 优先·与 `ownerType`/`gameId` 同族·判例㉑）。
 */
const VERIFY_SAVE_TRUTHY = ['1', 'true', 'yes', 'on'];
function readVerifySave(req) {
  const raw = (req.body && req.body.verifySave !== undefined) ? req.body.verifySave : (req.query && req.query.verifySave);
  if (raw === true) return true;
  if (raw === undefined || raw === null || raw === '') return false;
  return VERIFY_SAVE_TRUTHY.includes(String(raw).trim().toLowerCase());
}

/**
 * ★P2-14·D-1：**合法"伪档 id"**（`UserSave` 里**永不存在**·但仓内调用点**合法**）⇒ `verifySave` **豁免**之。
 *
 * 依据（令文 P2-14 逐字："**不得误伤**仓内合法伪档 id（`'default'`、PC-3c 点名的 `save_local_*`、`TEMPLATE_SAVE_ID`）"）：
 *   · `TEMPLATE_SAVE_ID`（`__template__`）——模板层哨兵档（`game-characters-panel` / `settings.html` NPC 入口在用）；
 *   · `'default'`——`game-characters-panel.js`（原 :461）/ `game-dialogue.js`（原 :442）的 `|| 'default'` 兜底；
 *   · `save_local_*`——PC-3c 施工令点名的**纯本地存档**（服务端永不落库）。
 * ★它们**自我声明**是本地/哨兵档，不是"声称是真档" ⇒ 不在 `verifySave` 的核验范围（把"本地档"当"真档"验 = **过严**）。
 */
const LOCAL_PSEUDO_SAVE_IDS = ['default'];
function isLocalPseudoSaveId(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return false;
  if (s === QianlongService.TEMPLATE_SAVE_ID) return true;
  if (LOCAL_PSEUDO_SAVE_IDS.includes(s.toLowerCase())) return true;
  return /^save_local_/i.test(s);
}

/**
 * ★P2-14 补锚（P3-f 指出该族"**现无锚**"）：`verifySave` 命中"**档不可用**"时打一根针。
 * 前缀统一 `PLAYERGUARD2-`（供统一实测一把捞）；**用名非 ID**（无档名可名时只落**尾 6 位**，
 * 照 `user-character.html` `tailId()`（原 :1506）的"内部标识截尾"同族纪律）；**文案区分成因**。
 * ★P2-15：写路径扩面后新增一类调用方——`PUT` **不加载 owner 文档**（改前即按 `req.params.id` 直查·
 *   owner-agnostic）⇒ 该路径只有 `ownerId` 没有 `name`；此时**沿用同一条"截尾"纪律**落 `…尾6位`，
 *   绝不把全长内部 id 写进日志（"用名非 ID"）。
 */
function probeSaveUnavailable(owner, cause, saveId, saveName) {
  const who = owner?.name
    || (owner?.ownerId ? ('…' + String(owner.ownerId).slice(-6)) : '(无名)');
  const tag = saveName || ('…' + String(saveId || '').slice(-6));
  safeProbe('PLAYERGUARD2-档不可用', `玩家=${who} 成因=${cause} 存档=${tag}`);
}

/**
 * ★P2-15（2026-09-12 小地道·雷定音「标记玩家专属 + 扩到写路径」）：`verifySave` 核验**单入口**。
 *
 * ── 为什么是"一个函数"而不是各处一段（判例㉑ 对称性）──────────────────────────────
 *   **7 个端点共用**它：3 条读路径（`GET /:id/qianlong`、`GET /:id/relationships`、`GET …/drill-path`——
 *   前两条经 `gameIdOf`，第三条按珠查不取书号故**不涉核验**）+ **4 条写路径**
 *   （`POST /:id/qianlong`、`PUT /:id/qianlong/:beadId`、`POST /:id/qianlong/regenerate`、
 *   `POST /:id/qianlong/sync-template`）。写路径的调用点**必须落在任何写动作之前**（先核验、后写）。
 *
 * ── 三态 ────────────────────────────────────────────────────────────────────────
 *   · `{ok:true, doc:null, verifyRan:false}` = **未核验**（标记缺省/假值 · **非玩家维度** ·
 *     `saveId` 缺参形态 · 合法伪档 id 豁免）⇒ 调用方**一律走原路径**（判例㉓「默认值就是契约」）；
 *   · `{ok:true, doc, verifyRan:true}` = **通过**（档在 ∧ 该档有 `gameId`）⇒ `doc` 供下游复用（不重复查库）；
 *   · `{ok:false, g}` = **不通过** ⇒ 读路径经 `noBookMessage` 出 **400 + (ii) 文案**；
 *     写路径**一个字节都不落库**（判例⑯）。
 *
 * ★**玩家专属**（P2-15 第 1 条·雷定音 A）：条件 = `owner.ownerType === 'playerCharacter'`。
 *   `verifySave` 是**玩家页**为"选中的档可能是幻影档"买的保险（P3-f §1.4·由 P2-12「总是带 gameId」
 *   由不可达变可达）；**NPC 维度没有该语义**（NPC 的 `gameId` 归 owner 文档所有、且仓内**没有任何
 *   NPC 入口**会送该标记）⇒ 让 NPC 参与核验只会把"H-1 绝对零变化"打出 6 个洞（P2-14 实测残留）。
 *
 * @param {{ownerType?:string,name?:string,ownerId?:string}|null} owner owner 解析结果（或等价轻量对象）
 * @param {import('express').Request} req
 * @returns {Promise<{ok:true,doc:object|null,saveId:*|string,verifyRan:boolean}
 *                  |{ok:false,g:{state:string,saveId:*|string,reason:string}}>}
 */
async function runVerifySave(owner, req) {
  const saveId = (req.body && req.body.saveId) || (req.query && req.query.saveId);
  const skip = { ok: true, doc: null, saveId, verifyRan: false };
  // ★P2-15 第 1 条：**玩家专属**（NPC 维度不参与核验 ⇒ NPC 侧绝对零变化）
  if (!owner || owner.ownerType !== ownerResolver.OWNER_TYPE_PLAYER_CHARACTER) return skip;
  if (!readVerifySave(req)) return skip;
  if (!isUsableId(saveId)) return skip;             // 缺参形态归既有收口（P2-12' saveId 参数不能为空'）
  if (isLocalPseudoSaveId(saveId)) return skip;     // 合法伪档 id 豁免（令文"不得误伤"）
  const doc = await UserSave.findById(saveId).select('gameId name').lean();
  if (!doc) {
    probeSaveUnavailable(owner, '档不存在', saveId);
    return { ok: false, g: { state: 'save-unresolved', saveId, reason: 'save-not-found' } };
  }
  if (!doc.gameId) {
    probeSaveUnavailable(owner, '该档无 gameId', saveId, doc.name);
    return { ok: false, g: { state: 'save-unresolved', saveId, reason: 'save-no-game' } };
  }
  return { ok: true, doc, saveId, verifyRan: true };
}

/**
 * ★P2-15：核验**不通过**的**唯一一处**出口 —— 读路径与写路径**同一句**（**400 + (ii) 文案**·
 * 判例㉑ 同源 / 判例㉒ 归因诚实）。★写路径调用它之后**必须立刻 `return`**（返回值恒为"已写响应"，
 * 与 `loadOwner` 同族约定）；`runVerifySave` 只在**玩家维度**失败 ⇒ `noBookMessage` 必落 (ii) 分支。
 */
function verifySaveFail(res, owner, v) {
  return ResponseUtil.error(res, noBookMessage(owner, v.g), 400);
}

/** ★P2-12：归因文案（**唯一一处**·判例㉒ 三态分开 + NPC 侧保留原文案） */
const MISSING_GAME_ID_MESSAGE = 'gameId 缺失（角色文档与请求均未带）';                    // (iii) NPC ⇒ **原文案不动**
// (i) ★P2-14·D-4 就地更正：原文案「…且请求未带 gameId/saveId…」对 `saveId ∈ {'undefined','null','   '}`
//   这三格是**半说谎报**（请求**确实带了** saveId·只是值不可用）。改「未带**可用的**」⇒ 无论"没带"
//   还是"带了垃圾值"都成立（**改措辞·不新增子态**：用户动作相同，多一个态只增维护面不加信息量）。
const PLAYER_NO_SAVE_MESSAGE = '无法确定书籍：该 owner 无 gameId 字段，且请求未带可用的 gameId/saveId（珠子按存档隔离）';   // (i)
const PLAYER_TEMPLATE_NO_GAME_MESSAGE = '无法确定书籍：模板层（saveId=__template__）不按存档推算，且该 owner 无 gameId 字段、请求未带 gameId（珠子按存档隔离）';   // (i) 子态

/**
 * ★P2-12：按**归因**给 400 文案（判例㉒ ⇒ 三态分开；不许把"没选档"说成"角色文档缺 gameId"）。
 * @param {{ownerType:string}} owner  owner 解析结果（P2-2 单入口）
 * @param {{state:string,saveId?:string}} g  `gameIdOf` 的归因结果
 */
function noBookMessage(owner, g) {
  // ★TD-FACTIONREL-TL4（§九.2-④·措辞级）：world 合成 doc 无 gameId——「角色文档」对天下不诚实
  //   ⇒ 归入既有分支家族：档在但查不到仍走 (ii) 句；缺书号给天下专属措辞
  if (owner && owner.ownerType === ownerResolver.OWNER_TYPE_WORLD) {
    if (g.state === 'save-unresolved') return `存档 ${g.saveId} 不存在或缺少 gameId`;
    return '天下大势缺书号（请求须带 gameId·world 无文档可取）';
  }
  // (iii) NPC 文档无 `gameId` ⇒ **保留原文案**（雷定音边界：本批只治玩家侧归因）
  if (!owner || owner.ownerType !== ownerResolver.OWNER_TYPE_PLAYER_CHARACTER) return MISSING_GAME_ID_MESSAGE;
  if (g.state === 'save-unresolved') return `存档 ${g.saveId} 不存在或缺少 gameId`;       // (ii) 档有但查不到 / 该档无 gameId
  if (g.state === 'template-no-game') return PLAYER_TEMPLATE_NO_GAME_MESSAGE;              // (i) 子态·★真机形态
  return PLAYER_NO_SAVE_MESSAGE;                                                           // (i) owner 无 gameId ∧ 请求无 gameId ∧ 无可用 saveId
}

/**
 * ★P2-8·D2：gameId 取法（owner 文档优先 → 请求入参 → **存档级**）。
 * `UserCharacter` **无** `gameId` 字段（定音 D2：不加字段）⇒ 玩家侧必须从存档取。
 *
 * ★P2-12：返回值改为 **`{ gameId, state }`** —— 让 400 能按**归因**分文案（判例㉒）。
 *   `state`：`owner`（owner 文档自带）/ `request`（请求带 gameId）/ `save`（存档级推算成功，D2）/
 *            `no-save`（无可用 saveId）/ `template-no-game`（哨兵档·无处推算）/ `save-unresolved`（档在但取不到 gameId）
 * ★P2-14·D-1：新增 **`verifySave` 前置核验**（仅标记为真时）⇒ 失败时返回
 *   `{ state:'save-unresolved', saveId, reason:'save-not-found' | 'save-no-game' }` + 打针 `PLAYERGUARD2-档不可用`。
 *   `reason` **只用于埋点/自证**（(ii) 文案对两因**同一句**·令文逐字要求"用既有 (ii) 文案"）。
 * ★P2-15：核验块抽成 **单入口 `runVerifySave`**（**玩家专属**·与四条写路径**同一处**判据·判例㉑）；
 *   写路径已核验过时经 `preVerified` 传入 ⇒ **同一请求内不重复查库**（结论不可变）。
 */
async function gameIdOf(owner, req, preVerified) {
  const own = owner?.doc?.gameId;
  if (own) return { gameId: own, state: 'owner' };
  const bodyGame = req.body && req.body.gameId;
  const queryGame = req.query && req.query.gameId;
  const saveId = (req.body && req.body.saveId) || (req.query && req.query.saveId);

  // ★★P2-14·D-1 / P2-15 核心：`verifySave` 为真 ∧ **玩家维度** ⇒「`saveId` 必须是一个真实存档」——
  //   核验必须**先于**"请求带 gameId"的短路（D-1 的病灶正是该短路：档不存在也照样 200 空珠串）。
  //   缺省（不带标记）或 NPC 维度 ⇒ 本块**整块跳过** ⇒ 旧行为逐字不变（判例㉓）。
  const v = preVerified || await runVerifySave(owner, req);
  if (!v.ok) return v.g;                                          // ⇒ 调用方按 (ii) 出 400
  const saveDoc = v.doc;                                          // 核验通过时复用（避免下游重复查）

  if (isUsableId(bodyGame)) return { gameId: String(bodyGame).trim(), state: 'request' };
  if (isUsableId(queryGame)) return { gameId: String(queryGame).trim(), state: 'request' };
  // ★缺参形态（'' / 'undefined' / 'null' / 非法形态）⇒ **按缺参处理·不得进 findById**（P2-12）
  if (!isUsableId(saveId)) return { gameId: null, state: 'no-save' };
  // 哨兵档（模板层）：不经 UserSave 查找 ⇒ 无显式 gameId 时**无处推算**（P2-12 子态归因）
  if (saveId === QianlongService.TEMPLATE_SAVE_ID) return { gameId: null, state: 'template-no-game' };
  const save = saveDoc || await UserSave.findById(saveId).select('gameId').lean();
  if (!save?.gameId) {                                                                     // (ii)
    return { gameId: null, state: 'save-unresolved', saveId, reason: save ? 'save-no-game' : 'save-not-found' };
  }
  return { gameId: save.gameId, state: 'save' };
}

/** 标签写"是否真命中"（两种写法统一判据）——★判据判**载体落地后的真状态**（PLAYERGUARD §〇.5 E-1 教训） */
function tagWriteMatched(r) {
  if (!r) return 0;
  if (typeof r.matchedCount === 'number') return r.matchedCount;   // updateOne 结果
  return r._id ? 1 : 0;                                            // findByIdAndUpdate 返回文档（null=未命中）
}

/**
 * ★P2-3：「失败要有声」的唯一落点——`matchedCount === 0` = 改前那种**静默 no-op**（最坏失败形态·判例㉒）。
 * 珠已落而标签索引缺失 ⇒ Logger.error + `PLAYERGUARD2-标签写失败` 针（统一实测销账面）。
 */
/**
 * ★P2-16·F（2026-09-12 小地道·P2-15 回执 §⑦.2 抓获的**误报形态**收窄）：**"该珠本应有标签"判据**
 *   —— `matchedCount === 0` **该不该报** 的**唯一一处**判据（判例㉑：不许按调用来源各判一套）。
 *
 * 病灶（真机 2026-09-12 18:13:51 抓获）：`PUT` **修订框架珠**（summary/flesh）走 `detail → 标签同步`
 *   分支 ⇒ 框架珠**本来就没有**指向它的 `relationshipTags` ⇒ `matchedCount === 0` 是**正常**，
 *   却被 P2-3 的"失败要有声"报成「标签未落库（matchedCount=0）」（★"无标签可同步" ≠ "写失败"·判例㉒）。
 *
 * 判据（与实现一致·承 P3-e 教训：针文说"未落库"就必须真的只在"该落而未落"时报）：
 *   · 事件珠（`eventType === 'yaobian'`）= POST 建珠的**必挂关系**语义（Joi `tag`/`targetCharId` 双必填）
 *     ⇒ 标签索引缺失即"应落而未落" ⇒ **必须报**（P2-3 的初衷一字不动）；
 *   · 珠上已带 `targetCharIds`（指称对象）⇒ 同族 ⇒ **必须报**；
 *   · **框架珠**（`eventType` 非 `yaobian`、且无 `targetCharIds`）⇒ 本就没有标签语义 ⇒ **不得报**。
 * ★本判据只收窄**触发条件**，不动 P2-3 的**报错能力**（真失败时 `Logger.error` + 针照旧）。
 *
 * ★**TD-20261117-ENTITYREF 件B 追加（雷 2026-11-17 15:51 定音 Q1~Q4）**：本函数判的是
 *   「**这颗珠该不该有标签**」，不是「它是不是事件珠」——而"纯事件珠"（tag 与 targetCharId 都不给）
 *   **本来就没有标签语义**（契约已由"双必填"改为"要么都填·要么都空"）。
 *   ⇒ 入参补第二参 `pair = { tag, targetCharId }`：**没有成对声明 ⇒ 一律不报**（否则纯事件珠每次都假警报
 *     「标签未落库」，把"设计选择"报成"写失败"·判例㉒）。
 *   · 缺省第二参（老调用点）⇒ 沿用"事件珠=该挂关系"的旧口径（**行为不静默放宽**）。
 */
function beadShouldCarryTag(bead, pair) {
  if (!bead) return false;
  // ★件B：显式声明"纯事件珠"（成对为空）⇒ 不写卡、不报错
  if (pair && !(pair.tag && pair.targetCharId)) return false;
  if (bead.eventType === 'yaobian') return true;
  return Array.isArray(bead.targetCharIds) && bead.targetCharIds.length > 0;
}

function reportTagWrite({ owner, tag, targetName, beadEntryId, matched, phase }) {
  const headline = `玩家=${owner?.name || owner?.ownerId || '(无名)'} 标签=${tag} 结果=未落库（matchedCount=0）`
    + ` ownerType=${owner?.ownerType || '?'} 归属集合=${owner?.collection || '?'}`;
  Logger.error('[QianlongRoute] 标签未落库（matchedCount=0·珠已落但标签索引缺失·判例㉒ 不许静默）:'
    + ` ownerType=${owner?.ownerType} ownerId=${owner?.ownerId} tag=${tag} → ${targetName || ''}`
    + ` 珠=${beadEntryId} 阶段=${phase}`);
  safeProbe('PLAYERGUARD2-标签写失败', headline);
  return matched;
}

// ══════════════════════════════════════════════════════════════════════════════════════════════
// ★★C-2（TD-DEADBUCKET-2 2026-09-13 小地道）：**越界坐标的「响亮警示」**（雷 2026-09-12 定音 P2-1**(b)**/P2-2）
//
// ── 定音口径（逐字：**不 400·不自动吸附**）────────────────────────────────────────────────────
//   写入的 `spacetime` 若**不落在该 (gameId,saveId,ownerType,ownerId) 任何框架珠区间内** ⇒
//   **仍然写成功**，只在**回执里响亮带出**警示。理由（雷）：**拒绝(400)会挡住合法创作**
//   （"前世/框架外事件"是合理叙事）；**自动吸附 = 静默改用户的数**（判例㉒ 明令禁止）。
//
// ── 用**哪套轴**判（★施工令 §〇 的教训：两套轴混用 ⇒ 已由 DEADBUCKET-3 D-1 消灭）──────────────
//   · **改前**：前端判宿主用**年轴**（`public/js/qianlong-editor/tree-renderer.js` 年轴 `totalOf`（原 :10）只算
//     `origin/epoch/cycle/era/year`·忽略 month/day/hour），后端判据用 `toTotalYears`（含月/日/辰小数）
//     ⇒ 两轴在**非归一形态珠**上给出不同值（真库 `chnv2_1788190859149_2460`：年轴 1269577 /
//     分数轴 1269577.9972）⇒ P3 全库穷举证伪 **C-2 漏报**（`∪后端\∪前端 = 16.0164 年`·16 个整数坐标
//     ⇒ 编辑器落「未定位」而后端**不发警示**）。
//   · **改后（TD-DEADBUCKET-3 2026-09-13·D-1）**：前端 `QEAxis.totalOf` = 本判据的 `axisOfYears`
//     **同一函数逐字同口径**（`public/js/qianlong-editor/axis.js`；层跨度表亦同源）⇒ 两侧宿主判定
//     **构造性恒等** ⇒ **漏报窗口 = 0 ∧ 误报窗口 = 0**（不再依赖"文案说可能"来兜底）。
//     ⇒ 本判据仍是**唯一一处**，只是"编辑器那一侧"终于与它同轴。
//
// ── 三态（判例㈡「不许静默·也不许误报」的完整面）────────────────────────────────────────────
//   ① **有坐标 ∧ 无宿主区间** ⇒ 返回警示对象（挂到回执的珠对象上 + `Logger.warn` + 实测针）；
//   ② **有坐标 ∧ 落进某区间** ⇒ 返回 `null`（**不得**有警示——误报比不报更坏）；
//   ③ **无坐标**（`spacetime` 缺省 / 空对象）⇒ 返回 `null`：**"没有坐标" ≠ "坐标越界"**，
//      同一句话用在两处即判例㉒ 说谎报（无坐标形态由渲染器的「未定位」枝覆盖）。
//
// ── 判据唯一一处（判例㉑）──────────────────────────────────────────────────────────────────
//   两条写路径（`POST /:id/qianlong`、`PUT /:id/qianlong/:beadId`）**共用本 helper**，
//   且判的是**落库后的真状态**（读回库的 `spacetime`），不判客户端原始 JSON。
// ══════════════════════════════════════════════════════════════════════════════════════════════

/** ★TD-DEADBUCKET-3（D-3「链表与 span 表单一来源」）：本文件的 `HOST_SPAN_YEARS` / `HOST_LAYER_TYPES`
 *  / `DRILL_CHAIN_BY_LAYER` / `LAYER_SEG_COUNT` 改前是**手抄表**（与 `services/qianlongService.js`
 *  的 `spanYears` 三元式、`public/js/qianlong-editor/drill.js` 的 `CHAIN` 各一份）
 *  ⇒ `month` 珠"在链表上"而"跨度为 0" ⇒ **200 + 空路径**（静默失败·判例㉒）。
 *  现全部**由 `config/time-hierarchy.js` 同源派生**（判例㉑ 单入口）：链表键 = 宿主层集合
 *  = 跨度表的键 ⇒ 三者**不可能再不一致**。改前口径（宿主层 = `{cycle,epoch,era,year}`·`origin`
 *  不作为宿主·前端同判）**逐字保留**。 */

/**
 * 后端轴取位。★`toTotalYears(null)` 与 `toTotalYears({})` **都返回 0** —— 那是**大荒历元年这个合法轴位**，
 * 不是"无坐标" ⇒ 必须先判形态再取位；否则"缺坐标的框架珠"会伪装成"覆盖 `[0, span)` 的宿主"
 * （= C-3 那个 `null` 被数值化的同族错误·**两轴同病**⇒ 两轴同守）。
 */
function axisOfYears(sp) {
  if (!sp || typeof sp !== 'object' || !Object.keys(sp).length) return NaN;
  return toTotalYears(sp);
}

/** 越界判据（返回警示对象 / `null`）——**唯一一处**（见上方注释块的三态） */
async function outOfRangeWarning({ gameId, saveId, ownerType, ownerId, spacetime }) {
  const t = axisOfYears(spacetime);
  if (!Number.isFinite(t)) return null;                                  // ③ 无坐标/形不成坐标 ⇒ 不是"越界"
  const hosts = await ChronicleV2.find({
    gameId, saveId, ownerType, ownerId,
    qianlong: true,
    layerType: { $in: HOST_LAYER_TYPES },                                // 与前端 `[...eras,...years,...fwHigh]` 同集合
    eventType: { $ne: 'yaobian' }                                        // 前端框架节点 = `isFrameworkBead`（事件珠不当宿主）
  }).select('entryId layerType spacetime').lean();
  const host = hosts.find(fw => {
    const s = axisOfYears(fw.spacetime);
    const span = HOST_SPAN_YEARS[fw.layerType] || 0;
    return Number.isFinite(s) && span > 0 && t >= s && t < s + span;
  });
  if (host) return null;                                                 // ② 落在某框架珠区间内 ⇒ 无警示
  return {                                                               // ① 越界 ⇒ 响亮（但**不改数**）
    code: 'OUT_OF_FRAMEWORK_RANGE',
    axis: 'backend-total-years',
    t,
    // ★文案偏离上报（判例㉒「服从指令 vs 服从事实」）：令文示例句尾是"编辑器**将**把它显示在「未定位」枝"，
    //   本判据按**后端分数轴**判、而改前编辑器按**前端年轴**判宿主——两轴区间在边界上有 ≈ `frac(t_F)` 年的
    //   错位窗口（真库非归一形态珠：后端区间下界 `X.9972` / 前端 `X`）⇒ "将"在窗口内会变成**说谎报**。
    //   ⇒ 首句（判据本身）**照令文**，尾句据实降为"**可能**"（不承诺具体归属·施工令 §〇 的建议亦同）。
    //   ★TD-DEADBUCKET-3（D-1 统一两轴）后：编辑器与判据**同轴同函数** ⇒ 该错位窗口已消失，
    //     尾句说"将"在**事实**上也成立；但主会话已裁定"宁可少承诺、不可说错话"⇒ **保留「可能」不动**
    //     （更弱的真话仍是真话·判例㉒ 只禁说谎报，不要求把话说到最强）。
    message: '该坐标不在任何框架珠区间内（后端分数轴判定·含月/日/辰·与编辑器同轴），编辑器可能把它显示在「未定位」枝'
  };
}

/**
 * 写路径共用：把越界警示挂到**回执的珠对象**上（POST/PUT 同一处·判例㉑）。
 * ★警示**永不阻塞写**（珠已落库；查宿主失败 ⇒ 静默放过——**宁可漏报，不可误伤**写入面）。
 */
async function attachOutOfRangeWarning(beadOut, { gameId, saveId, ownerType, ownerId }) {
  try {
    const warn = await outOfRangeWarning({ gameId, saveId, ownerType, ownerId, spacetime: beadOut && beadOut.spacetime });
    if (!warn) return beadOut;
    beadOut.outOfRange = warn;
    Logger.warn('[QianlongRoute] ★C-2 坐标越界（珠已落库·不拒写·不吸附·判例㉒ 响亮不静默）:'
      + ` 珠=${beadOut.entryId} t=${warn.t} ownerType=${ownerType} ownerId=${ownerId} saveId=${saveId} gameId=${gameId}`);
    safeProbe('DEADBUCKET2-坐标越界', `珠=${beadOut.entryId} t=${warn.t} 归属=${ownerType}/${ownerId} 结果=写成功+回执带警示`);
  } catch (e) {
    Logger.warn('[QianlongRoute] C-2 越界判据查询失败（警示降级·写入不受影响）: ' + e.message);
  }
  return beadOut;
}

/**
 * @GET /api/characters/:id/qianlong?saveId=xxx
 * 出生档案（框架珠+事件珠 分层分组 + 标签索引）
 */
// ★四层史书 v3 B7（只读·登录闸·不依赖 :id）：整档模板物化缺口盘点（模板有 qianlong 而档内 qianlong=0 的角色）
//   静态路径注册在所有 /:id 路由之前，防参数路由吞掉 'materialization-gaps'。
router.get('/materialization-gaps/list', qianlongAuthGuard, async (req, res) => {
  try {
    const saveId = String(req.query.saveId || '').trim();
    if (!saveId || saveId === '__template__') return ResponseUtil.error(res, 'saveId 必填且须为真实档', 400);
    let gameId = String(req.query.gameId || '').trim();
    if (!gameId) {
      const sv = await UserSave.findById(saveId).select('gameId').lean().catch(() => null);
      gameId = String(sv?.gameId || '').trim();
    }
    if (!gameId) return ResponseUtil.error(res, '存档不存在或缺 gameId', 404);
    const out = await QianlongService.listOwnerMaterializationGaps({ gameId, saveId });
    return ResponseUtil.success(res, out);
  } catch (err) {
    Logger.error('[QianlongRoute] GET materialization-gaps 失败:', err);
    return ResponseUtil.error(res, '物化缺口盘点失败: ' + err.message, 500);
  }
});

router.get('/:id/qianlong', qianlongAuthGuard, async (req, res) => {
  try {
    // ★P2-2：owner 解析单入口（改前：`Character.findById` 写死 ⇒ 玩家角色必 404）
    const owner = await loadOwner(req, res, { lean: true });
    if (!owner) return;
    const character = owner.doc;
    const saveId = req.query.saveId;
    if (!saveId) return ResponseUtil.error(res, 'saveId 参数不能为空（存档隔离）', 400);
    // ★P2-12：归因三态（判例㉒）——改前此处一律「gameId 缺失（角色文档与请求均未带）」
    //   ⇒ 玩家侧"没选档/档取不到书号"被说成"角色文档缺 gameId" = **错误归因**。
    const g = await gameIdOf(owner, req);
    if (!g.gameId) return ResponseUtil.error(res, noBookMessage(owner, g), 400);
    // ★P2-12：缺参形态的 saveId（`'undefined'`/`'null'`/非法形态）**即便带了 gameId 也不能拿去查珠**
    //   —— 否则会用伪 saveId 查出一个"空珠串"并 **200**（= 把"没有可用档"说成"这档没珠"·判例㉒ 不许说谎报）
    if (!isUsableId(saveId)) return ResponseUtil.error(res, 'saveId 参数不能为空（存档隔离）', 400);
    const gameId = g.gameId;

    // TD-B V1·B11：来源探针（条件针·=editor 才记——from=card 时 settings 区块拉数据零痕·139 清单 M9）
    if (req.query.from === 'editor') {
      const { probe } = require('../utils/probeLogger');
      probe('S50-编辑器打开', `角色=${owner.name} saveId=${saveId} 来自=editor ownerType=${owner.ownerType}`);
    }

    // 全量直查（勿复用 recall——recall 是 prompt 消费侧采样口，世级只取最近 4 颗 ERA_FRAMEWORK_RECENT；
    // API 是编辑器/角色卡消费面，分层全量返回·T2-2 实测抓获 eraFramework 4/7 截尾）
    const beads = await ChronicleV2.find({
      gameId, saveId, ownerType: owner.ownerType, ownerId: owner.ownerId, qianlong: true
    }).sort({ layer: -1, 'spacetime.year': 1, createdAt: 1 })
      .select('entryId layerType layer ageTag summary flesh eventType source spacetime createdAt yaoProfile.hexagram yaoProfile.yaoOffsets yaoProfile.yaoArray yaoAnchor yaoChange versionHistory renown eventActorIds targetCharIds metadata.roster qianlong ownerType ownerId').lean();   // ★TD-20261222-ROSTER-LEADER-TIME：补 ownerType/ownerId/targetCharIds/metadata.roster/qianlong 以给 isRoster 标记（与名册读面同一判据，见下方 withLabels）。其余投影注释照旧：flesh 入选择集（2026-09-02：编辑卡 detail 预填需要·否则修订时看不见原文）；yaoProfile（ID-QIANLONG-YAOFACE 风险④·GET 缺卦象→前端编辑取不到旧卦）；yaoProfile.yaoArray（TD-QIANLONG-YAOFACE-A 2026-09-05 边改边测：六爻图示阴阳棒需要·否则 fallback 全阳爻·难观察明细）；yaoAnchor/yaoChange/versionHistory（TD-QIANLONG-YAOFACE-A 2026-09-05：事件珠"触及之爻"读回预填需要·否则改了刷新不见·复用经历珠结构 chronicle-v2.js `yaoProfile`（原 :357-386）/`versionHistory`（原 :500-515））；★renown（2026-09-28 雷实测「勾了此事必传，关闭再打开勾又没了」）——**读侧投影白名单漏字段**：写侧八段已通（库内 renown=true），但本投影不取 ⇒ 编辑器收不到 ⇒ 勾选框永远填不上。与物化/同步白名单漏字段（EMB-5/YAOFACE-Q3/renown）**同型·第四例**（判例㉒）；★eventActorIds（★TD-20260928-ACTORS N-2d·§四-甲 **第 7 段**·写口链九段之第 7 段·**同型第五例**）：`world` 事件珠「涉及人物」写侧九段全通而此处不取 ⇒ **读不回**（多选框永远填不上）⇒ C-E1 契约锚（写入口字段必须能读回）会强制本键存在。

    // ★TL-6（W8·令 §四「物化缺口警报针」）：faction/world 档内 0 珠而模板有珠 ⇒ 警报——「新档空树」欠账
    //   （TL-4 令 :90）的机器可读哨（师兄现象回潮的第一信号·TD-B2 §五 S51-物化缺口族）。
    //   ★角色侧不扩（角色侧机制一字不动）；哨兵档本身不警（模板层是正源非缺口面）；有珠/直调零额外查询。
    if ((owner.ownerType === ownerResolver.OWNER_TYPE_FACTION || owner.ownerType === ownerResolver.OWNER_TYPE_WORLD)
      && beads.length === 0 && saveId !== QianlongService.TEMPLATE_SAVE_ID) {
      const tplGap = await ChronicleV2.countDocuments({
        gameId, saveId: QianlongService.TEMPLATE_SAVE_ID, ownerType: owner.ownerType, ownerId: owner.ownerId, qianlong: true
      });
      if (tplGap > 0) {
        safeProbe('S51-物化缺口', `ownerType=${owner.ownerType} owner=${owner.name} 档=…${String(saveId).slice(-8)} 模板珠数=${tplGap} 档内=0`);
      }
    }

    const isEvent = b => b.eventType === 'yaobian';
    // ★P1-2（TD-DEADBUCKET 2026-09-12）：**框架珠判据唯一一处** + 事件珠组 = 「其余一切」
    //
    // ── 病（令 §一 L4·第二入口）────────────────────────────────────────────────────
    //   改前四分组是 `isEvent` 与三条 `layerType ∈ {...}` 的**并列**写法 ⇒ **结构上不穷举**：
    //   `eventType ≠ 'yaobian'` ∧ `layerType ∈ {month, day, hour}` 的珠 **四组都不进** ⇒ 后端就吞了
    //   （真库当前 0 颗受害者——靠"框架珠恰好是 consolidated+框架层 / 事件珠恰好是 yaobian"的
    //    **数据约定**凑巧穷举；约定一破就吞珠）。
    // ── 药（判例㉑：判据只许有一处）──────────────────────────────────────────────────
    //   · 框架判据抽出**一个** `isFrameworkBead`，三个框架组**都用它**（而不是各写一遍 layerType 列表）；
    //   · `eventBeads` = **它的补集**（`!isFrameworkBead(b)`·不是 `isEvent(b)`）⇒
    //     **四组构成完备划分**：并集 == 查回珠全集、两两不交 ⇒ 「和 == 总数」**按构造成立**（非巧合）。
    //   · ★不新增第五组（前端不读的第五组 = 再造一个"写了没人读"·登记项 R-3）。
    //   ⇒ 语义面：`yaobian` 且框架层者照旧归 `eventBeads`（改前 `filter(isEvent)` 亦如此）；
    //     框架珠照旧按 `cycle/epoch/origin | era | year` 三分；**唯一变化**是"非法组合"从"被吞"变"可见"。
    const FRAMEWORK_LAYERS = ['cycle', 'epoch', 'origin', 'era', 'year'];
    const isFrameworkBead = b => !isEvent(b) && FRAMEWORK_LAYERS.includes(b.layerType);
    // 历法三标（2026-09-02 雷定音历法模型）：大荒历绝对年+年号区间（轩辕历）+相对故事开场——
    // 跨角色对表用（拜师珠与收徒珠同一时间锚）；服务端算好，前端零换算；精度到日不到辰（雷定音）。
    const CalendarDisplay = require('../services/calendarDisplay');
    const cal = await CalendarDisplay._load(gameId);
    // ★TD-20261222-ROSTER-LEADER-TIME：读侧显式给 isRoster（服务端名册域同判据），
    //   前端不再靠形状/三元组猜“名册可不可编”；通用事件 PUT 亦据此拒写（见下方 PUT）。
    const withLabels = beads.map(b => ({
      ...b,
      labels: CalendarDisplay.computeLabels(b.spacetime, cal),
      ...(rosterFacts.isRosterBead(b) ? { isRoster: true, rosterKind: b.metadata?.roster?.kind || 'join' } : {})
    }));
    return ResponseUtil.success(res, {
      characterId: owner.ownerId,
      ownerType: owner.ownerType,
      name: owner.name,
      relationshipTags: character.relationshipTags || [],
      groups: {
        frameworkHigh: withLabels.filter(b => isFrameworkBead(b) && ['cycle', 'epoch', 'origin'].includes(b.layerType)),
        eraFramework: withLabels.filter(b => isFrameworkBead(b) && b.layerType === 'era'),
        yearFramework: withLabels.filter(b => isFrameworkBead(b) && b.layerType === 'year'),   // TD-B V0·B4：凡龄角色年级框架组（M1 消费面 B 侧）
        eventBeads: withLabels.filter(b => !isFrameworkBead(b))                               // ★P1-2：补集（穷举·非"只认 yaobian"）
      }
    });
  } catch (err) {
    Logger.error('[QianlongRoute] GET qianlong 失败:', err);
    return ResponseUtil.error(res, '出生档案查询失败: ' + err.message, 500);
  }
});

/**
 * @POST /api/characters/:id/qianlong
 * 新增事件珠（玩家/编辑器填充·爻变珠）——珠先写→标签后写（M4 写序）
 */
router.post('/:id/qianlong', qianlongAuthGuard, validateBody(qianlongSchemas.createEventBead), async (req, res) => {
  try {
    const owner = await loadOwner(req, res);   // ★P2-2 单入口（非 lean：标签写要文档/模型）
    if (!owner) return;
    // ★P2-15（雷定音「扩到写路径」）：**先核验、后写** —— 幻影档 ⇒ **400 + (ii) 文案**，
    //   且**一颗珠都不落库**（判例⑯）。判据与读路径**同一处**（`runVerifySave`·玩家专属）；
    //   核验结论经 `v` 传给 `gameIdOf` 复用（同一请求内不重复查库）。
    const v = await runVerifySave(owner, req);
    if (!v.ok) return verifySaveFail(res, owner, v);
    const character = owner.doc;
    // ★TD-20260928-ACTORS（N-2d·§四-甲 第 5 段·取参）：`eventActorIds` 必在此解构（下方 payload 用）——
    //   world 事件珠「涉及人物」；其余 ownerType 读侧兼容、**本批不开写口**（令 §三.1）。
    const { tag, targetCharId, detail, summary, ageTag, spacetime, layerType, saveId, renown, eventActorIds } = req.body;
    // ★TD-FACTIONREL-TL3（令 §三-4/§九 增补）：faction 判据变量**一处**（PUT 同式复用·判例㉑）；
    //   势力 + 哨兵档 ⇒ 400（与 regenerate 同文·判据同函数 templateSaveViolation）。
    // ★TD-FACTIONREL-TL4（令 §三 TL-4a + P1 §二-10）：world 并列判据（**变量上并列·不改名**）——
    //   天下大势 Q-3「对象皆无」（tag/targetCharId 全跳·比 faction 更彻底）。
    const isFaction = owner.ownerType === ownerResolver.OWNER_TYPE_FACTION;
    const isWorld = owner.ownerType === ownerResolver.OWNER_TYPE_WORLD;
    // ★TD-20261108-YINGWU-Y3（件⑤·R3 收口·令 §五）：object 并列判据（变量上并列·不改名·判例㉑ 一处）。
    //   病（Y-2 已实证）：Joi 已放开 object 的 tag/targetCharId（Y-1 A4），但**路由实现没跟**——
    //   `skipTargetCheck` 只含 faction/world ⇒ object 不带 targetCharId 直接
    //   `400「targetCharId 不存在: undefined」`，与 Y-1 A4「可空」契约**互斥**。
    //   药：照 PUT 已落地形态（`isObjectPut`·:1104/:1129）在本端点补同一条判据；行为面 = 三处扩、其余不动。
    const isObject = owner.ownerType === ownerResolver.OWNER_TYPE_OBJECT;
    // ★★TD-20260928-ACTORS（N-2d·**S-1 补修**·P3 反核 2026-09-28 · P0 裁定「400 响亮·不许静默忽略」）：
    //   `eventActorIds`（涉及人物）**只对 world 开写口**（令 §三.1）——★P3 实测**角色侧 POST 带它 ⇒ 200 且落库**
    //   ⇒ 该约束此前**只在前端**（`isWorldSave` 是客户端礼貌），**服务端没有闸**。
    //   ⇒ 现补服务端闸：**非 world 携带该字段（含空数组 `[]`）一律 400**；**不传** ⇒ 照常（缺省即契约·判例㉓）。
    //   ★判据用「携带」而非「非空」：空数组是**合法的清空语义**，静默接受它就是"看起来支持、实际越权"（判例㉒）。
    //   ★前端零误伤已核实：非 world 侧 `qeActorIds === undefined` ⇒ JSON 序列化即丢弃 ⇒ 不触发本闸。
    if (!isWorld && eventActorIds !== undefined) {
      return ResponseUtil.error(res, 'eventActorIds 仅天下大势事件珠可写（当前 ownerType=' + owner.ownerType + '）', 400);
    }
    // ★TL-6（W2·T2 渐进改道）：faction/world + 哨兵档 ⇒ **分流合法**（端点已翻·见 TEMPLATE_WRITE_FLIPPED·
    //   本端点已登记 ⇒ 违规恒 null 直通）；未翻端点/角色侧行为不变（400 护栏仍在函数内·fail-closed）。
    const tplViolation = templateSaveViolation(owner.ownerType, saveId, 'post');
    if (tplViolation) return ResponseUtil.error(res, tplViolation, 400);   // ★TL-6：护栏接线保留（渐进改道可逆）
    // targetCharId 存在性校验（Joi 做不了 DB 查·route 内查库·135 清单 §5.3）
    // ★P2-2 注：targetCharId 是**关系对象**（世界角色·契约指向 `characters`），**不是**本请求的 owner
    //   ⇒ 此处**保持** `Character.findById` 不动（3 处"已 owner-agnostic"的端点复核纪律同源）。
    // ★TD-FACTIONREL-TL3：faction 且 targetCharId 缺省 ⇒ **跳过校验**（势力事件可无人对象·定音 #3）；
    //   faction **带了** targetCharId ⇒ 校验照跑（语义=事件涉及角色·合法）。
    // ★TD-FACTIONREL-TL4：world 同闸并列（Q-3 对象皆无=可空不禁带）——**不扩则 world 无对象 POST
    //   落 `Character.findById(undefined)` ⇒ 400/500**（P1 §二-11）。
    // ★TD-20261108-YINGWU-Y3（件⑤）：object 同闸并列——应物事件不必指人（物的事不必指人·Y-1 A4 契约）。
    //   不扩 ⇒ `Character.findById(undefined)` ⇒ 400「targetCharId 不存在: undefined」（与契约互斥）。
    const skipTargetCheck = (isFaction || isWorld || isObject) && !targetCharId;
    // ★TD-20261117-ENTITYREF 件A（雷 2026-11-17 15:51 定音 Q1）：target 解析**唯一入口** =
    //   `entityRefResolver.resolveRef()`（characters → usercharacters）。
    //   改前此处 `Character.findById(targetCharId)` 只认 NPC ⇒ 玩家自定义角色（`mem_*`）恒 400
    //   ⇒ "NPC 记得玩家，但关系写不进玩家的卡"。同源纪律见 `services/ownerResolver.js`（owner 侧先例·判例㉑）。
    const target = skipTargetCheck ? null : await entityRefResolver.resolveRef(targetCharId);
    if (!skipTargetCheck && !target) return ResponseUtil.error(res, 'targetCharId 不存在: ' + targetCharId, 400);
    // ★P2-12：`gameIdOf` 返回值改为 `{gameId,state}`（本端点文案**不在** P2-12 要求的两处之内 ⇒ 逐字不动）
    const g = await gameIdOf(owner, req, v);
    if (!g.gameId) return ResponseUtil.error(res, '角色文档缺 gameId，无法落珠', 400);
    const gameId = g.gameId;

    // 事件珠坐标归一（2026-09-02 雷问「以哪个为准」）：写入一律平铺（大荒历绝对年·高位恒 1）——
    // 钻取段的分解坐标在此归一；皇极高位由 labels.hjgLabel 派生显示，不存两套写法
    const flatSp = spacetime ? QianlongService.toFlatSpacetime(spacetime) : undefined;

    // YF-2（2026-09-04 离昭定音）：作者选卦+点动爻 → yaoProfile（建珠写口·POST 无 preset·birthSnapshot=undefined）
    const hasHex = typeof req.body.hexagramName === 'string' && req.body.hexagramName !== '';
    const hasOffsets = Array.isArray(req.body.movingYaoOffsets) && req.body.movingYaoOffsets.length > 0;
    let yaoProfile;
    if (hasHex || hasOffsets) {
      try {
        yaoProfile = QianlongService.buildYaoProfileFromSelection({
          hexagramName: req.body.hexagramName,
          movingYaoOffsets: req.body.movingYaoOffsets,
          birthSnapshot: undefined
        });
      } catch (e) { return ResponseUtil.error(res, e.message, 400); }
    }

    // M4 写序①：珠先写（record 成功拿 entryId）
    const bead = await ChronicleService.record({
      gameId, saveId,
      layerType: layerType || 'hour',
      spacetime: flatSp,
      ownerType: owner.ownerType,
      ownerId: owner.ownerId,
      narrativeDensity: 'flesh',
      summary,
      // TD-QIANLONG-EMB-7（2026-09-03 雷定音·事件珠写口 flesh 漏透传）：POST 建珠时 detail 未写进 flesh——
      // record 字段白名单漏 flesh（narrativeDensity:'flesh' 只是标记）。同 PUT（`setOps.flesh = detail`（原 :172））口径补透传，
      // 否则事件珠只有向量无 flesh（fleshLen=0·"标题+血肉"渲染缺肉）。harm.
      flesh: detail || undefined,
      eventType: 'yaobian',
      qianlong: true,
      ageTag: ageTag || '',
      // ★TD-FACTIONREL-TL3：faction 可无对象 ⇒ targetCharIds 空数组（character/playerCharacter 侧恒必填·逐字不变）
      targetCharIds: targetCharId ? [targetCharId] : [],
      // ★TD-20260927-RENOWN（N-2·§四-丙 **第 5 段·POST**）：作者钦定「此事必传」⇒ 闻名判据源③。
      //   ★缺本段 = 静默丢弃（珠落了·标记没了）；判据送 `!== undefined`（false 是有意义的值）。
      renown: renown !== undefined ? renown : undefined,
      // ★TD-20260928-ACTORS（N-2d·§四-甲 第 5 段·POST payload）：世界事件珠「涉及人物」（事件元数据·非关系标签·
      //   Q-3 界线见令 §二）。★`!== undefined` 而非 `|| undefined`：**空数组是合法的「清空」**。
      //   ★缺本段 = 静默丢弃（珠落了·涉人没了）；本值经 `_buildBead` 白名单落库（第 4 段）。
      eventActorIds: eventActorIds !== undefined ? eventActorIds : undefined,
      yaoProfile,
      // TD-QIANLONG-YAOFACE-A（2026-09-05 雷定音·复用经历珠结构）：新建事件珠带"触及之爻"（只写被触动那一爻）
      // 现实依据：`ChronicleService.record`（原 :137/:139/:145）已透传 yaoAnchor/yaoChange/versionHistory
      yaoAnchor: req.body.yaoAnchor || undefined,
      yaoChange: req.body.yaoChange || undefined,
      versionHistory: req.body.yaoChange ? { updateCount: 1, updates: [{
        timestamp: new Date(),
        previousVersion: req.body.yaoChange.preManifest || '',
        currentVersion: req.body.yaoChange.postManifest || '',
        triggerEncounter: '作者',
        shiftDirection: req.body.yaoChange.shiftDirection || '趋于完整',
        condensedSummary: req.body.yaoChange.condensedText || ''
      }], currentVersion: req.body.yaoChange.postManifest || '', condensedSummary: req.body.yaoChange.condensedText || '' } : undefined,
      source: 'qianlong_api'
    });

    // P2（2026-09-03 雷定音·正向集成）：新增事件珠后生成向量（flesh=detail·对齐凝练珠）——
    // 用 req.userId 解析管理员专用 embedding key；失败静默降级（不阻塞保存·向量只是召回增强）
    if (bead?.entryId && detail) {
      try {
        await QianlongService.generateEmbeddingForBead({ gameId, saveId, beadId: bead.entryId, text: detail, userId: req.userId });
      } catch (_) { /* 向量失败静默（已在 helper 内降级） */ }
    }

    // M4 写序②：标签后写——同 tag+targetCharId 已存在 → $set 更新（一人多身份：同 target 不同 tag 各自成条）
    // ★P2-3（2026-09-12）：**按 ownerType 写对集合**（改前写死 `Character` ⇒ 玩家 UC 恒 matchedCount=0 = 静默 no-op）
    // ★TD-FACTIONREL-TL3（令 §三-4/§九.3·数据安全闸）：**faction 整段跳过**（单闸·判据=isFaction 一处·PUT 同式）——
    //   Faction 无 relationshipTags 字段；不闸的实测形态（P1 §一-B-d 内存库实证）：strict 把 $push 剥皮成空更新
    //   但 findByIdAndUpdate 返回 truthy 文档 ⇒ matched=1 ⇒ **谎报 tagWriteOk=true 平安**（最坏静默形态）。
    // ★TD-FACTIONREL-TL4：world 同闸（哨兵归属无载体文档·标签写对 world 不可达·P1 §二-12）。
    //   ★TD-20261108-YINGWU-Y3（件⑤·R3）：object 同闸——Object 模型**无 `relationshipTags` 字段**
    //     （strict 剥皮 ⇒ 写了是静默 no-op，而 `findById(objectId)` 更会 CastError）
    //     ⇒ 不闸就是"S5 谎报 tagWriteOk=true"（与 PUT 同一判据·:1129）。
    let tagWriteOk = true;
    let tagMatched = 0;
    // ★TD-20261117-ENTITYREF 件B：**纯事件珠**（tag 与 targetCharId 都不给）不写卡——
    //   契约已改为"要么都填（关系珠）·要么都空（纯事件珠）"（Joi 半填 400）。
    //   不加本门 ⇒ 纯事件珠会以 `tag=undefined` 去写卡（`$push {tag:undefined,…}` 或恒 matched=0 假警报）。
    if (!isFaction && !isWorld && !isObject && tag && targetCharId) {
    const OwnerModel = ownerResolver.modelForOwnerType(owner.ownerType);
    try {
      const exists = (character.relationshipTags || []).some(t => t.tag === tag && t.targetCharId === targetCharId);
      const writeRes = exists
        ? await OwnerModel.updateOne(
          { _id: character._id, relationshipTags: { $elemMatch: { tag, targetCharId } } },
          { $set: { 'relationshipTags.$.detail': detail, 'relationshipTags.$.yaobianBeadId': bead.entryId } }
        )
        : await OwnerModel.findByIdAndUpdate(character._id, {
          $push: { relationshipTags: { tag, targetCharId, detail, yaobianBeadId: bead.entryId } }
        });
      tagMatched = tagWriteMatched(writeRes);
      // ★P2-3「失败要有声」：matchedCount=0 不再是静默 no-op（判例㉒）
      // ★P2-16·F：本路径**恒为事件珠**（上方 `eventType:'yaobian'` ⇒ `beadShouldCarryTag` 恒真）
      //   ⇒ "失败要有声"逐字保留；判据与 PUT 路径**同一处**（判例㉑ 单入口）。
      if (tagMatched === 0 && beadShouldCarryTag(bead, { tag, targetCharId })) {
        tagWriteOk = false;
        reportTagWrite({
          owner, tag, targetName: target.name,
          beadEntryId: bead.entryId, matched: tagMatched, phase: 'POST 建珠后写标签'
        });
      }
    } catch (tagErr) {
      tagWriteOk = false;
      Logger.error('[QianlongRoute] 标签后写失败（珠已落·GET /relationships 幂等重建兜底·M4）:', tagErr.message);
      safeProbe('PLAYERGUARD2-标签写失败', `玩家=${owner.name || owner.ownerId} 标签=${tag} 结果=写入异常（${String(tagErr.message).slice(0, 60)}） ownerType=${owner.ownerType}`);
    }
    }   // ★TL-3/TL-4：!isFaction && !isWorld 单闸收尾（★Y-3 追加 !isObject）
    // ★TD-FACTIONREL-TL3（令 §九 增-②）：targetCharId 缺省后 `target=null` ⇒ 裸引 `target.characterName`
    //   会 TypeError 500 ⇒ 两处兜底 '（无对象）'（S50/S51 针族其余部分逐字不动）。
    const targetLabel = target ? target.name : '（无对象）';
    // TD-B V2·B19：S50 触点针（条件针·成功才记·D9 后端触点方案）
    const { probe } = require('../utils/probeLogger');
    probe('S50-事件珠保存', `角色=${owner.name} saveId=${saveId} 层级=${bead.layerType} 标签=${tag}→${targetLabel} tagWriteOk=${tagWriteOk} ownerType=${owner.ownerType}`);
    // TD-B2·B2-19：S51-模板写针（条件针·模板层书写有据）
    // ★TL-6（W2·T2 拆闸后 faction/world 模板写可达）：主语按 ownerType 诚实分流——角色/玩家支针文**逐字不动**，
    //   faction/world 扩支带量（ownerType+档尾 8 位+珠数·珠数=该 owner 模板层珠总数·写入后对账量）。
    if (saveId === QianlongService.TEMPLATE_SAVE_ID && !isFaction && !isWorld && !isObject) {
      probe('S51-模板写', `角色=${owner.name} 珠=${bead.entryId} 层级=${bead.layerType} 标签=${tag}→${targetLabel} 档=__template__`);
    }
    if (saveId === QianlongService.TEMPLATE_SAVE_ID && isFaction) {
      const n = await templateBeadCount({ gameId, ownerType: owner.ownerType, ownerId: owner.ownerId });
      probe('S51-模板写', `势力=${owner.name} ownerType=faction 珠=${bead.entryId} 层级=${bead.layerType} 标签=${tag || '（无）'}→${targetLabel} 珠数=${n} 档=…${String(saveId).slice(-8)}`);
    }
    if (saveId === QianlongService.TEMPLATE_SAVE_ID && isWorld) {
      const n = await templateBeadCount({ gameId, ownerType: owner.ownerType, ownerId: owner.ownerId });
      probe('S51-模板写', `天下=天下 ownerType=world 珠=${bead.entryId} 层级=${bead.layerType} 标签=${tag || '（无）'}→${targetLabel} 珠数=${n} 档=…${String(saveId).slice(-8)}`);
    }
    // ★TD-20261108-YINGWU-Y3（件⑤·令 §五「可选 :896 模板针 object 支」）：应物支主语诚实归因
    //   （不扩 ⇒ 上面角色支写「角色=寒雪剑」= 受众错位·判例㉒；tag 无对象时写「（无）」）。
    if (saveId === QianlongService.TEMPLATE_SAVE_ID && isObject) {
      const n = await templateBeadCount({ gameId, ownerType: owner.ownerType, ownerId: owner.ownerId });
      probe('S51-模板写', `应物=${owner.name} ownerType=object 珠=${bead.entryId} 层级=${bead.layerType} 标签=${tag || '（无）'}→${targetLabel} 珠数=${n} 档=…${String(saveId).slice(-8)}`);
    }
    // ★TD-FACTIONREL-TL3（令 §三-7）：势力保存成功针（用名非 ID·档尾 6 位·失败静默）
    if (isFaction) {
      safeProbe('潜龙-势力-编辑', `势力=${owner.name} 层级=${bead.layerType} 档=…${String(saveId).slice(-6)}`);
    }
    // ★TD-FACTIONREL-TL4（令 §三 TL-4a-4·照势力针先形）：天下大势保存成功针
    //   （名恒「天下」·档尾 6 位·失败静默——S50/S51 针族逐字不动）
    if (isWorld) {
      safeProbe('潜龙-大势-编辑', `天下=天下 层级=${bead.layerType} 档=…${String(saveId).slice(-6)}`);
      // ★TD-20260928-ACTORS（N-2d·§三.3）：世界事件珠「涉及人物」带量针——**成功写入之后**打（写失败天然不打）
      await probeWorldActors(saveId, bead);
    }
    // 落点标签随行（2026-09-02 雷实测「写完不知落到哪年哪月」）：保存回执+挂树即时可显
    // 注意：record 返回的是 Mongoose 文档——非 schema 字段会被 toJSON 剥掉（实测抓获 labels:null），先转 POJO 再挂
    const beadOut = bead.toObject ? bead.toObject() : { ...bead };
    try {
      const CalendarDisplay = require('../services/calendarDisplay');
      const cal = await CalendarDisplay._load(gameId);
      beadOut.labels = CalendarDisplay.computeLabels(beadOut.spacetime, cal);
    } catch (e) { /* 标签失败不阻塞落库 */ }
    // ★C-2（TD-DEADBUCKET-2）：越界坐标**响亮警示**（判**落库后的真状态**·不拒写·不吸附·只挂回执）
    await attachOutOfRangeWarning(beadOut, {
      gameId, saveId, ownerType: owner.ownerType, ownerId: owner.ownerId
    });
    return ResponseUtil.success(res, {
      bead: beadOut,
      // ★TD-FACTIONREL-TL3（令 §九.3）：faction 标签写整段跳过 ⇒ 回执置 **null**（**勿送 true**——
      //   strict 剥皮后"返回 truthy 文档"会把 matched=1 谎报成平安，P1 §一-B-d 形态 A 实证）。
      // ★TD-FACTIONREL-TL4：world 同置 null（无载体·勿谎报·P1 §二-12）。
      //   ★TD-20261108-YINGWU-Y3（件⑤·R3 收尾）：object 同置 null——消灭 S5 谎报 `tagWriteOk=true`
      //     （Object 无 relationshipTags ⇒ 恒 matched=0；真值回 true 就是"看起来写成功"的最坏形态）。
      tagWriteOk: (isFaction || isWorld || isObject) ? null : tagWriteOk,
      tagMatched: (isFaction || isWorld || isObject) ? null : tagMatched,
      ownerType: owner.ownerType
    });
  } catch (err) {
    Logger.error('[QianlongRoute] POST qianlong 失败:', err);
    return ResponseUtil.error(res, '事件珠写入失败: ' + err.message, 500);
  }
});

/**
 * @PUT /api/characters/:id/qianlong/:beadId
 * 修剪/丰富事件珠（钻取深化落点）——只动 qianlong 珠（红线：存量珠保护）
 */
router.put('/:id/qianlong/:beadId', qianlongAuthGuard, validateBody(qianlongSchemas.updateEventBead), async (req, res) => {
  try {
    const { summary, detail, ageTag, spacetime, saveId, tag, targetCharId } = req.body;
    // ★TD-20260927-RENOWN（N-2·PUT）：`renown` **故意不解构**——`setOps` 处直接读 `req.body.renown`
    //   并判 `!== undefined`（解构后变量名易被后续"顺手"改成真值判据·此处保留入参面显式）。
    if (!saveId) return ResponseUtil.error(res, 'saveId 参数不能为空（存档隔离）', 400);
    // ★P2-2：ownerType 单入口取法（本端点的珠查询**已 owner-agnostic by 入参**——设计稿 §1.6 的 3 处之一，
    //   改前即以 `req.params.id` 直查，故此处只需把 ownerType 从"字面"换成"入参"）
    const rawType = ownerTypeRaw(req);
    if (!ownerResolver.isKnownOwnerType(rawType)) {
      return ResponseUtil.error(res, invalidOwnerTypeMessage(rawType), 400);   // ★TL-3：文案归一（改前手写副本·判例㉑）
    }
    const beadOwnerType = ownerResolver.normalizeOwnerType(rawType);
    // ★★TD-20261108-YINGWU-Y2（件②·A 案·令 §2.2「PUT 最小安全处理」）：object 维度**显式分支**。
    //   本端点不调 `loadOwner`（P1 实证·设计稿 §1.6 的三处之一）⇒ 只补**两件**（不做完整重写）：
    //     ① 先过 gameId 桥 + 存在性：缺书号 ⇒ 400「应物缺书号」·查无 ⇒ 404「应物不存在」
    //        （失败语义与 `loadOwner` 同源·同一只 `resolveObjectGameId`）；
    //     ② 标签同步面（下方两处按 `_id` 写/读）对 object **同 faction/world 一样跳过** ——
    //        Object 模型**无 `relationshipTags` 字段**（strict 剥皮 ⇒ 写了是静默 no-op，
    //        而 `findById('obj_…')` 更会直接 CastError）⇒ 不跳过就是"看起来接线、实际写空"。
    //   ★判据变量 `isObjectPut` 只此一处（与 isFactionPut/isWorldPut 并列·判例㉑）。
    const isObjectPut = beadOwnerType === ownerResolver.OWNER_TYPE_OBJECT;
    if (isObjectPut) {
      const objectGameId = await resolveObjectGameId(req);
      if (!objectGameId) {
        return ResponseUtil.error(res, '应物缺书号（gameId）：请带 gameId 或可解析的 saveId', 400);
      }
      const objectDoc = await ownerResolver.modelForOwnerType(beadOwnerType)
        .findOne({ gameId: objectGameId, objectId: req.params.id }).select('objectId').lean();
      if (!objectDoc) {
        return ResponseUtil.error(res, `应物不存在：${req.params.id}（gameId=${objectGameId}）`, 404);
      }
    }
    // ★P2-15：本端点**不加载 owner 文档**（改前即按 `req.params.id` 直查 = owner-agnostic·设计稿 §1.6 的 3 处之一）
    //   ⇒ 核验只按 `ownerType` 维度传**轻量对象**（`runVerifySave` 只认 `playerCharacter`），
    //   **不**新增 `loadOwner` 调用——那会把 NPC 侧的 404 文案换掉 ⇒ H-1 面破口（判例㉓ 缺省即契约）。
    //   ★位置在**珠查询之前** ⇒ "先核验、后写"（幻影档连珠都不查、更不写）。
    const v = await runVerifySave({ ownerType: beadOwnerType, ownerId: req.params.id }, req);
    if (!v.ok) return verifySaveFail(res, { ownerType: beadOwnerType }, v);
    // ★TD-FACTIONREL-TL3（令 §九.2-③）：势力 + 哨兵档 ⇒ 400（判据与 POST/regenerate 同一处函数）
    // ★TD-FACTIONREL-TL4：world 同闸（§九.2-① 文案参数化·函数改名 templateSaveViolation）
    // ★TL-6（W2·T2 渐进改道）：本端点已翻（'put' 在登记表）⇒ faction/world 模板修订分流合法；护栏接线保留。
    const tplViolation = templateSaveViolation(beadOwnerType, saveId, 'put');
    if (tplViolation) return ResponseUtil.error(res, tplViolation, 400);
    const bead = await ChronicleV2.findOne({
      entryId: req.params.beadId, saveId,
      ownerType: beadOwnerType, ownerId: req.params.id, qianlong: true
    });
    if (!bead) return ResponseUtil.error(res, '潜龙事件珠不存在（或非 qianlong 珠·禁改）', 404);
    // ★TD-20261222-ROSTER-LEADER-TIME：名册档案不是作者事件珠——不许穿通用事件卡 PUT 改时间/层/flesh。
    //   名册专用改时口 = PUT /api/factions/:id/roster/:entryId/time（loose coupling：路由单闸、先拒后写）。
    if (rosterFacts.isRosterBead(bead)) {
      return ResponseUtil.error(res, '名册档案由势力名册专用写口维护——通用潜龙事件 PUT 禁改（请到势力面板📋名册修订时间）', 409);
    }

    // ★★TD-20260928-ACTORS（N-2d·**S-1 补修**·P3 反核 · P0 裁定「400 响亮」）：PUT 同闸——
    //   非 world 携带 `eventActorIds`（含 `[]`）⇒ **400**，不许静默忽略。
    //   ★**判据变量在此声明**（原位于 `detail 同步` 段之前·今**上移**）：闸必须落在 `updateOne` **之前**
    //     （判例⑯「接线了≠接在生产链上」+ 写前判·勿半写）；`isFactionPut`/`isWorldPut` 仍**唯一一处**（判例㉑）。
    const isFactionPut = beadOwnerType === ownerResolver.OWNER_TYPE_FACTION;   // 判据与 POST 同式一处（判例㉑）
    const isWorldPut = beadOwnerType === ownerResolver.OWNER_TYPE_WORLD;       // ★TL-4：变量上并列·不改名
    // ★Y-2：`isObjectPut` 在上面 object 解析段声明（标签同步面同 faction/world 跳过·见该处注）
    if (!isWorldPut && req.body.eventActorIds !== undefined) {
      return ResponseUtil.error(res, 'eventActorIds 仅天下大势事件珠可写（当前 ownerType=' + beadOwnerType + '）', 400);
    }

    const setOps = {};
    if (summary) setOps.summary = summary;
    if (ageTag !== undefined) setOps.ageTag = ageTag;
    if (detail) setOps.flesh = detail;   // detail→flesh（珠正文 `flesh` 通道（原 :125））
    // ★TD-20260927-RENOWN（N-2·§四-丙 **第 5 段·PUT**）：作者钦定「此事必传」可取消。
    //   ★判据必须是 `!== undefined`（**不是真值判据**）——真值判据会让 `renown:false` 无法落库
    //     ⇒ 取消勾选成**静默 no-op**（P1 §四-2 明列的施工纪律）。
    if (req.body.renown !== undefined) setOps.renown = req.body.renown;
    // ★TD-20260928-ACTORS（N-2d·§四-甲 第 6 段·写口链九段之第 6 段·PUT `setOps`）：
    //   世界事件珠「涉及人物」（事件元数据·非关系对象·Q-3 界线见令 §二）。
    //   ★判据**必须**是 `!== undefined`（**不是真值判据**）——真值判据会让 `[]` 落不了库
    //     ⇒ "取消全部涉及人物"成**静默 no-op**（与 renown 同一枚硬币·P1 §四-A-2 的反事实靶点）。
    if (req.body.eventActorIds !== undefined) setOps.eventActorIds = req.body.eventActorIds;
    // 2026-09-02 雷实测：重新定位支持（编辑卡八维输入从「能看不能改」变为真写口）
    // 坐标归一平铺（与 POST 同口径——写入不存两套坐标写法）
    if (spacetime && typeof spacetime === 'object' && Object.keys(spacetime).length) {
      setOps.spacetime = QianlongService.toFlatSpacetime(spacetime);
    }
    // 2026-09-02 雷实测抓获：tag/targetCharId 可改——珠上指称锚+标签重挂（静默丢弃=最坏形态）
    // tag/targetCharId 改动 → 对象存在性校验前置（勿半写：珠先改后 400=半吊子状态）
    // ★★TD-20261124-RELIDPAIR-G5（收口报告 G-5 技术债·本批收口）：改前此处仍 `Character.findById(targetCharId)`
    //   ——与 POST 的**单入口**（`entityRefResolver`）不一致 ⇒ **PUT 侧仍写不进玩家自定义角色作对象**
    //   （POST 200 建珠成功、随后 PUT 改对象 ⇒ 400；或编辑器只走 PUT 时恒拒）。
    //   ⇒ 与 POST 同源：`resolveRef()`（characters → usercharacters）；400 文案逐字不变。
    if (targetCharId) {
      const target = await entityRefResolver.resolveRef(targetCharId);
      if (!target) return ResponseUtil.error(res, 'targetCharId 不存在: ' + targetCharId, 400);
    }
    if (targetCharId) setOps.targetCharIds = [targetCharId];
    // YF-2（2026-09-04 离昭定音）：作者选卦+点动爻 → yaoProfile（后台运算·birthSnapshot 保留）
    const hasHex = typeof req.body.hexagramName === 'string' && req.body.hexagramName !== '';
    const hasOffsets = Array.isArray(req.body.movingYaoOffsets) && req.body.movingYaoOffsets.length > 0;
    if (hasHex || hasOffsets) {
      const preset = bead.yaoProfile ? (bead.yaoProfile.toObject?.() || bead.yaoProfile) : {};
      if (!hasHex && !(preset.hexagram || '')) {
        // 无卦则动爻无意义（范畴约束）：珠原无彼时卦·先选卦再点动爻
        return ResponseUtil.error(res, '请先选「彼时卦」再置动爻（无卦则动爻无意义）', 400);
      }
      let build;
      try {
        build = QianlongService.buildYaoProfileFromSelection({
          hexagramName: hasHex ? req.body.hexagramName : (preset.hexagram || ''),
          movingYaoOffsets: hasOffsets ? req.body.movingYaoOffsets : (preset.yaoOffsets || []),
          birthSnapshot: preset.birthSnapshot
        });
      } catch (e) {
        return ResponseUtil.error(res, e.message, 400);   // 非法卦→400（离昭风险①·勿落 500）
      }
      setOps.yaoProfile = { ...preset, ...build };   // birthSnapshot 由 preset 保留·不覆盖
    }
    // TD-QIANLONG-YAOFACE-A（2026-09-05 雷定音·复用经历珠结构）：事件珠"触及之爻"——只写被触动那一爻（九为色）
    // 现实依据同 `yaoExperienceService` `recordYaoExperience` 构建段（原 :275-307）：yaoAnchor.position=哪根爻·yaoChange.postManifest=这一爻的色
    // 八为底（先天爻辞）由 yaoAnchor.congenitalPhrase 承载·不动；同爻反复观照累积走 versionHistory（`versionHistory`（原 :500-515））
    const yaoAnchorBody = req.body.yaoAnchor;
    const yaoChangeBody = req.body.yaoChange;
    if ((yaoAnchorBody && yaoAnchorBody.position !== undefined) || yaoChangeBody) {
      const presetYao = bead.yaoAnchor ? (bead.yaoAnchor.toObject?.() || bead.yaoAnchor) : {};
      if (yaoAnchorBody && yaoAnchorBody.position !== undefined) {
        setOps.yaoAnchor = { ...presetYao, ...yaoAnchorBody };
      }
      if (yaoChangeBody) {
        setOps.yaoChange = { ...(bead.yaoChange ? (bead.yaoChange.toObject?.() || bead.yaoChange) : {}), ...yaoChangeBody };
        // 与经历珠合并路径对齐：同爻再次触动→版本累积（`versionHistory`（原 :500-515）·versionHistory.updateCount++）
        const vh = bead.versionHistory ? (bead.versionHistory.toObject?.() || bead.versionHistory) : { updateCount: 0, updates: [], currentVersion: '', condensedSummary: '' };
        vh.updates = Array.isArray(vh.updates) ? vh.updates : [];
        vh.updates.push({
          timestamp: new Date(),
          previousVersion: vh.currentVersion || bead.yaoChange?.postManifest || '',
          currentVersion: yaoChangeBody.postManifest || '',
          triggerEncounter: '作者',
          shiftDirection: yaoChangeBody.shiftDirection || '趋于完整',
          condensedSummary: yaoChangeBody.condensedText || ''
        });
        vh.updateCount = (vh.updateCount || 0) + 1;
        vh.currentVersion = yaoChangeBody.postManifest || '';
        vh.condensedSummary = yaoChangeBody.condensedText || '';
        setOps.versionHistory = vh;
      }
    }
    if (!Object.keys(setOps).length) return ResponseUtil.error(res, '无可更新字段', 400);
    await ChronicleV2.updateOne({ _id: bead._id }, { $set: setOps });

    // P2（2026-09-03 雷定音·正向集成）：修订（事件/framework）后更新向量（flesh=detail·对齐凝练珠）——
    // req.userId 解析管理员专用 key；失败静默降级（不阻塞保存·向量只是召回增强）
    if (bead.entryId && detail) {
      try {
        await QianlongService.generateEmbeddingForBead({ gameId: bead.gameId, saveId, beadId: bead.entryId, text: detail, userId: req.userId });
      } catch (_) { /* 向量失败静默 */ }
    }

    // detail 改动 → 同步 relationshipTags 对应条目（★P2-3：按 ownerType 写对集合 + 失败要有声）
    // ★TD-FACTIONREL-TL3（令 §三-5/§九.3·数据安全闸）：**faction 单闸跳过**——Faction 无 relationshipTags
    //   字段（strict 剥皮·P1 §一-B-d 四形态实证：此段对 faction 每次必报「matchedCount=0」误报针）。
    // ★TD-FACTIONREL-TL4（P1 §二-14）：world 同闸——哨兵归属无 relationshipTags 载体
    //   （不闸 = 「matchedCount=0 必报」误报针每次必打·与 faction 同机理）。
    // ★N-2d **S-1 补修**（2026-09-28）：`isFactionPut`/`isWorldPut` 的**声明已上移**至 `const setOps` 之前
    //   （理由：`eventActorIds` 非 world 闸必须在 `updateOne` 之前判）。此处仍用**同一对变量**——
    //   本条即"判据只许有一处"的留痕（判例㉑·未新增第二处判断）。
    if (detail && !isFactionPut && !isWorldPut && !isObjectPut) {
      const OwnerModel = ownerResolver.modelForOwnerType(beadOwnerType);
      try {
        const syncRes = await OwnerModel.updateOne(
          { _id: req.params.id, 'relationshipTags.yaobianBeadId': bead.entryId },
          { $set: { 'relationshipTags.$.detail': detail } }
        );
        if (tagWriteMatched(syncRes) === 0 && beadShouldCarryTag(bead)) {   // ★P2-16·F：只在"该珠本应有标签"时报（框架珠不报）
          // ★这一格正是改前**最坏的静默失败**：玩家标签（`yaobianBeadId` 指向本珠）在 UC 上
          //   ⇒ 改前写的是 `Character` ⇒ 恒 0 且无声。现在既写对集合，也在 0 时留痕。
          reportTagWrite({
            owner: { ownerType: beadOwnerType, ownerId: req.params.id, collection: ownerResolver.collectionNameForOwnerType(beadOwnerType) },
            tag: bead.ageTag || '(detail 同步)', targetName: '', beadEntryId: bead.entryId,
            matched: 0, phase: 'PUT detail→标签同步'
          });
        }
      } catch (tagErr) {
        Logger.error('[QianlongRoute] PUT 标签同步失败（幂等重建兜底）:', tagErr.message);
        safeProbe('PLAYERGUARD2-标签写失败', `角色=${req.params.id} 标签=(detail 同步) 结果=写入异常（${String(tagErr.message).slice(0, 60)}） ownerType=${beadOwnerType}`);
      }
    }
    // tag/targetCharId 改动 → 标签重挂（按 yaobianBeadId 找旧条目改写；无则新建——对象存在性校验同 POST）
    // ★TD-FACTIONREL-TL3：faction 同闸跳过（与 detail 同步段同一判据变量）；faction+带对象的存在性校验
    //   在上方 `targetCharId` 存在性校验段（原 :759-762）仍照跑（与 POST 同语义——事件涉及角色合法）。
    // ★TD-FACTIONREL-TL4：world 同闸跳过（哨兵归属无载体文档）。
    if ((tag || targetCharId) && !isFactionPut && !isWorldPut && !isObjectPut) {
      try {
        const OwnerModel = ownerResolver.modelForOwnerType(beadOwnerType);
        const character = await OwnerModel.findById(req.params.id);
        if (!character) {
          Logger.error(`[QianlongRoute] PUT 标签重挂：owner 不存在 ownerType=${beadOwnerType} ownerId=${req.params.id}`);
          safeProbe('PLAYERGUARD2-标签写失败', `玩家=${req.params.id} 标签=${tag || targetCharId} 结果=未落库（owner 不存在） ownerType=${beadOwnerType}`);
        } else {
          const tags = character.relationshipTags || [];
          const ix = tags.findIndex(t => t.yaobianBeadId === bead.entryId);
          if (ix >= 0) {
            const merged = { ...tags[ix].toObject?.() || tags[ix] };
            if (tag) merged.tag = tag;
            if (targetCharId) merged.targetCharId = targetCharId;
            if (detail) merged.detail = detail;
            tags[ix] = merged;
          } else if (tag && targetCharId) {
            tags.push({ tag, targetCharId, detail: detail || '', yaobianBeadId: bead.entryId });
          }
          character.relationshipTags = tags;
          await character.save();
          // ★判据判**载体落地后的真状态**（读回库·PLAYERGUARD §〇.5 E-1 教训）——不判客户端原始 JSON
          const back = await OwnerModel.findById(req.params.id).select('relationshipTags').lean();
          const landed = (back?.relationshipTags || []).some(t => String(t.yaobianBeadId || '') === String(bead.entryId));
          if (!landed) {
            reportTagWrite({
              owner: { ownerType: beadOwnerType, ownerId: req.params.id, name: character.name, collection: ownerResolver.collectionNameForOwnerType(beadOwnerType) },
              tag: tag || '(重挂)', targetName: '', beadEntryId: bead.entryId, matched: 0, phase: 'PUT 标签重挂（读回库未命中）'
            });
          }
        }
      } catch (tagErr) {
        Logger.error('[QianlongRoute] PUT 标签重挂失败（珠已改·非阻塞）:', tagErr.message);
        safeProbe('PLAYERGUARD2-标签写失败', `玩家=${req.params.id} 标签=${tag || targetCharId} 结果=写入异常（${String(tagErr.message).slice(0, 60)}） ownerType=${beadOwnerType}`);
      }
    }
    const updated = await ChronicleV2.findOne({ _id: bead._id }).lean();
    // 落点标签随行（修订回执·同 POST 口径）
    try {
      const CalendarDisplay = require('../services/calendarDisplay');
      const cal = await CalendarDisplay._load(bead.gameId);
      updated.labels = CalendarDisplay.computeLabels(updated.spacetime, cal);
    } catch (e) { /* 标签失败不阻塞 */ }
    // ★C-2（TD-DEADBUCKET-2）：越界坐标**响亮警示**（判**落库后的真状态**·不拒写·不吸附·只挂回执）
    await attachOutOfRangeWarning(updated, {
      gameId: updated.gameId, saveId, ownerType: beadOwnerType, ownerId: req.params.id
    });
    // TD-B V2·B19：S50 触点针（条件针·成功才记）·TD-YAOFACE-A 2026-09-05 补"触及之爻/显影"（G-8·否则爻色层不可观测）
    const { probe } = require('../utils/probeLogger');
    probe('S50-事件珠修订', `角色=${updated.characterAnchor?.characterName || updated.ownerId} saveId=${saveId} 珠=${updated.entryId} 字段=${Object.keys(setOps).join(',')} 卦象=${setOps.yaoProfile?.hexagram || '-'} 触及爻=${setOps.yaoAnchor?.position ?? '-'} 显影=${setOps.yaoChange?.postManifest ? '有' : '-'}`);
    // TD-B2·B2-19：S51-模板写针（条件针·模板层修订有据）
    // ★TL-6（W2）：主语按 ownerType 诚实分流——角色/玩家支针文**逐字不动**；faction/world 扩支带量
    //   （ownerType+档尾 8 位+珠数·珠数=该 owner 模板层珠总数；gameId 取珠面 updated.gameId——模板珠自带书号）
    if (saveId === QianlongService.TEMPLATE_SAVE_ID && !isFactionPut && !isWorldPut && !isObjectPut) {
      probe('S51-模板写', `角色=${updated.characterAnchor?.characterName || updated.ownerId} 珠=${updated.entryId} 层级=${updated.layerType} 修订字段=${Object.keys(setOps).join(',')} 档=__template__`);
    }
    if (saveId === QianlongService.TEMPLATE_SAVE_ID && isFactionPut) {
      const n = await templateBeadCount({ gameId: updated.gameId, ownerType: beadOwnerType, ownerId: req.params.id });
      const factionWho = updated.characterAnchor?.characterName || ('…' + String(req.params.id).slice(-6));
      probe('S51-模板写', `势力=${factionWho} ownerType=faction 珠=${updated.entryId} 层级=${updated.layerType} 修订字段=${Object.keys(setOps).join(',')} 珠数=${n} 档=…${String(saveId).slice(-8)}`);
    }
    if (saveId === QianlongService.TEMPLATE_SAVE_ID && isWorldPut) {
      const n = await templateBeadCount({ gameId: updated.gameId, ownerType: beadOwnerType, ownerId: req.params.id });
      probe('S51-模板写', `天下=天下 ownerType=world 珠=${updated.entryId} 层级=${updated.layerType} 修订字段=${Object.keys(setOps).join(',')} 珠数=${n} 档=…${String(saveId).slice(-8)}`);
    }
    // ★TD-20261108-YINGWU-Y3（令 §2.4「S51-模板写 主语加 object 支」）：PUT 侧同扩——名取珠面
    //   `objectAnchor.objectName`（本端点不加载 owner 文档·P2-15 纪律），无名回落尾 6 位（不落全长内部 id）。
    if (saveId === QianlongService.TEMPLATE_SAVE_ID && isObjectPut) {
      const n = await templateBeadCount({ gameId: updated.gameId, ownerType: beadOwnerType, ownerId: req.params.id });
      const objectWho = updated.objectAnchor?.objectName || ('…' + String(req.params.id).slice(-6));
      probe('S51-模板写', `应物=${objectWho} ownerType=object 珠=${updated.entryId} 层级=${updated.layerType} 修订字段=${Object.keys(setOps).join(',')} 珠数=${n} 档=…${String(saveId).slice(-8)}`);
    }
    // ★TD-FACTIONREL-TL3（令 §三-7）：势力保存成功针（层级+档尾 6 位·失败静默）。
    //   ★本端点不加载 owner 文档（P2-15 纪律）⇒ 名取珠面 characterAnchor，无名回落尾 6 位
    //   （照 probeSaveUnavailable 的"无名截尾"同族纪律·绝不落全长内部 id）。
    if (isFactionPut) {
      const factionWho = updated.characterAnchor?.characterName || ('…' + String(req.params.id).slice(-6));
      safeProbe('潜龙-势力-编辑', `势力=${factionWho} 层级=${updated.layerType} 档=…${String(saveId).slice(-6)}`);
    }
    // ★TD-FACTIONREL-TL4（令 §三 TL-4a-4·照势力针先形）：天下大势保存成功针——名恒「天下」
    //   （哨兵归属·无 owner 文档可查名·不落全长内部 id·同 probeSaveUnavailable 截尾纪律）
    if (isWorldPut) {
      safeProbe('潜龙-大势-编辑', `天下=天下 层级=${updated.layerType} 档=…${String(saveId).slice(-6)}`);
      // ★TD-20260928-ACTORS（N-2d·§三.3）：PUT 侧同针（读回 lean 文档 ⇒ 针反映**落库后的真状态**）
      await probeWorldActors(saveId, updated);
    }
    return ResponseUtil.success(res, updated);
  } catch (err) {
    Logger.error('[QianlongRoute] PUT qianlong 失败:', err);
    return ResponseUtil.error(res, '事件珠更新失败: ' + err.message, 500);
  }
});

// ══════════════════════════════════════════════════════════════════════════════════════════════
// ★★C-4（TD-DEADBUCKET-2 2026-09-13 小地道）：`anchorPath` 层序/index + `depth` 与珠层匹配
//   —— **fail-loud（400·与既有 `anchorYear` 越界 400 同族同口径）**
//
// ── 病（P3 反核 §七·5 抓获）────────────────────────────────────────────────────────────────
//   改前本端点只白名单 `depth`、只对**旧** `anchorYear` 做越界 400；`anchorPath` **零校验**：
//     · **乱序**（`[{year,3},{era,2}]`）⇒ 两条下沉支路叠加 ⇒ 坐标越界；
//     · **index=99** ⇒ 无夹取 ⇒ `t = 珠起点 + 2970 年`；
//     · **index=0/负数/NaN/null/非整数** ⇒ 被 `Math.max(0, …)` 夹到 0 ⇒ 静默当作 index=1（**最坏形态**）；
//     · **`depth` 与珠层不匹配**（`era` 珠 + `depth='era'`）⇒ 展开 12 个世段跨 360 年，
//       而本珠区间只有 30 年 ⇒ **段落到本珠之外**（= C-1 判据① 的违反）。
//
// ── 药（判据唯一一处·判例㉑）──────────────────────────────────────────────────────────────
//   `DRILL_CHAIN_BY_LAYER` = **与 `public/js/qianlong-editor/axis.js` 的同一张表**（珠层 → 可下钻链）；
//   `depth` 必须**正好是链上"下一层"**（`anchorPath` 已选 k 段 ⇒ `depth = chain[k]`）。
//   ★★TD-DEADBUCKET-3（D-3）：本表改前**手抄**（`month: ['day']`），而服务层跨度表对 `month` 给 0
//     ⇒ `month` 珠 `depth=day` **200 + 空路径**（静默失败·判例㉒）。现链/跨度/段数三者
//     **同源派生**（`config/time-hierarchy.js` 的 `DRILL_PARENT_LAYER` ＋ `LAYER_ORDER`）⇒
//     `month` **不在链上** ⇒ 落到 `chain.length === 0` 支 ⇒ **400 响亮**（文案含实际可钻层清单）。
//   ★**合法链零误伤**：UI 恒发 `anchorPath`，且逐层点击产出的正是"链上下一个 depth"——
//     cycle/epoch 珠 → `era`→`year`→`month`→`day`；era 珠 → `year`…；year 珠 → `month`…。
//   ★**旧兼容路**（客户端**未带** `anchorPath`）**不套"下一层"判据**（否则 `depth=month&anchorYear=5`
//     这条既有契约会被误伤）：只要求 `depth ∈ 本珠链`，`anchorYear` 仍走其既有护栏。
// ══════════════════════════════════════════════════════════════════════════════════════════════
/** 可钻层的清单（错误文案用·由链表派生 ⇒ 文案与实际判据同时演进） */
const DRILLABLE_LAYERS = Object.keys(DRILL_CHAIN_BY_LAYER).join('|');

/** 返回 400 文案（违规）/ `null`（合法）——纯函数（零 IO·可单测） */
function drillPathViolation({ bead, targetDepth, anchorPath }) {
  const layerType = bead && bead.layerType;
  const chain = DRILL_CHAIN_BY_LAYER[layerType] || [];
  if (!chain.length) return `该珠层不支持钻取（layerType=${layerType || '(缺)'}·可钻层：${DRILLABLE_LAYERS}）`;
  if (Array.isArray(anchorPath)) {
    for (let i = 0; i < anchorPath.length; i++) {
      const seg = anchorPath[i];
      if (!seg || typeof seg !== 'object' || Array.isArray(seg)) return `anchorPath 第 ${i + 1} 段须为 {layer,index} 对象`;
      if (seg.layer !== chain[i]) {
        return chain[i] === undefined
          ? `anchorPath 层数过深（${layerType} 珠的链只到 ${chain[chain.length - 1]}·收到 ${anchorPath.length} 段）`
          : `anchorPath 第 ${i + 1} 段层序错误：应为 ${chain[i]}，收到 ${JSON.stringify(seg.layer)}（须按 ${chain.join('→')} 顺序）`;
      }
      const n = Number(seg.index);
      const max = DRILL_SEG_COUNT[chain[i]];   // ★D-3：段数表由 config 派生（改前手抄·era=12 ≠ LAYER_SEG_COUNT.era=30）
      if (!Number.isInteger(n) || n < 1 || n > max) {
        return `anchorPath 第 ${i + 1} 段 index 越界（${chain[i]} 层须为 1~${max} 的整数，收到 ${JSON.stringify(seg.index)}）`;
      }
    }
    const expect = chain[anchorPath.length];
    if (expect === undefined) {
      return `anchorPath 已下钻到链末（${chain[chain.length - 1]}）⇒ 无可展开层（收到 depth=${String(targetDepth)}）`;
    }
    if (targetDepth !== expect) {
      return `depth 与珠层/anchorPath 不匹配：${layerType} 珠 + ${anchorPath.length} 段 anchorPath 应展开 ${expect}，收到 ${String(targetDepth)}`;
    }
    return null;
  }
  if (!chain.includes(targetDepth)) {
    return `depth 与珠层不匹配：${layerType} 珠可展开 ${chain.join('|')}，收到 ${String(targetDepth)}`;
  }
  return null;
}

/**
 * @GET /api/characters/:id/qianlong/drill-path?saveId=&beadId=&depth=&anchorYear=
 * 钻取坐标路径（TD-B V1·B11 + V3·B22）——包 qianlongService.buildDrillDownPath 纯函数。
 * M2 防伪造：后端按 beadId 查珠取其 spacetime/layerType，勿信前端坐标；anchorYear 仅 month 模式可选
 * 且必须落在珠覆盖区间内（越界 400·端点护栏双闸）。
 */
router.get('/:id/qianlong/drill-path', qianlongAuthGuard, async (req, res) => {
  try {
    const { saveId, beadId, depth, anchorYear, anchorPath } = req.query;
    if (!saveId) return ResponseUtil.error(res, 'saveId 参数不能为空（存档隔离）', 400);
    if (!beadId) return ResponseUtil.error(res, 'beadId 必填', 400);
    // P1（2026-09-03 雷定音 G3）：层级链下钻——depth 支持 era/year/month/day + anchorPath 逐层下沉。
    if (depth && !['year', 'month', 'day', 'era'].includes(depth)) return ResponseUtil.error(res, 'depth 仅支持 era|year|month|day', 400);
    const targetDepth = depth || 'year';
    // ★P2-2 复核：本端点改前即"已 owner-agnostic by 入参"（设计稿 §1.6 的 3 处之一：`req.params.id` 直查）
    //   —— 本批只把 `ownerType` 从字面换成入参（缺省 'character'·H-1），语义零变化。
    const rawType = ownerTypeRaw(req);
    if (!ownerResolver.isKnownOwnerType(rawType)) {
      return ResponseUtil.error(res, invalidOwnerTypeMessage(rawType), 400);   // ★TL-3：文案归一（改前手写副本·判例㉑）
    }
    const drillOwnerType = ownerResolver.normalizeOwnerType(rawType);
    const bead = await ChronicleV2.findOne({
      entryId: beadId, saveId, ownerType: drillOwnerType, ownerId: req.params.id, qianlong: true
    }).select('entryId layerType ageTag spacetime summary source gameId').lean();
    if (!bead) return ResponseUtil.error(res, '潜龙珠不存在（或非 qianlong 珠）', 404);

    // P1 anchorPath（JSON·[{layer,index}] 逐层下沉）——更直观的层级链。anchorYear 保留兼容旧调用
    let anchor = undefined;
    let parsedAnchorPath = undefined;
    if (anchorPath) {
      try {
        parsedAnchorPath = JSON.parse(anchorPath);
        if (!Array.isArray(parsedAnchorPath)) return ResponseUtil.error(res, 'anchorPath 须为数组', 400);
      } catch (e) { return ResponseUtil.error(res, 'anchorPath JSON 解析失败', 400); }
    } else {
      // ★D-3：跨度改读唯一来源（改前是本文件**第三份**手抄三元式，与 `config`、`qianlongService` 并存）
      const spanYears = hostSpanYears(bead.layerType);
      if (anchorYear !== undefined) {
        if (targetDepth !== 'month') return ResponseUtil.error(res, 'anchorYear 仅 month 深度可用', 400);
        const ay = Number(anchorYear);
        if (!Number.isInteger(ay)) return ResponseUtil.error(res, 'anchorYear 须为整数', 400);
        if (spanYears && (ay < 1 || ay > spanYears)) {
          return ResponseUtil.error(res, `anchorYear 越界（珠内序数第 1~${spanYears} 年）`, 400);
        }
        anchor = ay;
      }
    }

    // ★C-4（TD-DEADBUCKET-2）：**先校验、后展开**——层序/index/depth 违规一律 400（fail-loud）
    const drift = drillPathViolation({ bead, targetDepth, anchorPath: parsedAnchorPath });
    if (drift) return ResponseUtil.error(res, drift, 400);

    const path = QianlongService.buildDrillDownPath({ bead, targetDepth, anchorYear: anchor, anchorPath: parsedAnchorPath });
    // 历法三标随行（钻取段也带年号标签——跨角色对表到段）
    const CalendarDisplay = require('../services/calendarDisplay');
    const cal = await CalendarDisplay._load(bead.gameId || req.query.gameId);
    const pathLabeled = path.map(seg => ({ ...seg, labels: CalendarDisplay.computeLabels(seg.spacetime, cal) }));
    // TD-B V3·B25：S50 触点针（条件针·成功才记）
    const { probe } = require('../utils/probeLogger');
    probe('S50-钻取下钻', `角色=${req.params.id} 珠=${beadId} 深度=${targetDepth} 段数=${path.length}${parsedAnchorPath ? ' anchorPath=' + anchorPath : ''}`);
    return ResponseUtil.success(res, { beadId, depth: targetDepth, anchorYear: anchor ?? null, path: pathLabeled });
  } catch (err) {
    Logger.error('[QianlongRoute] GET drill-path 失败:', err);
    return ResponseUtil.error(res, '钻取路径查询失败: ' + err.message, 500);
  }
});

/**
 * @POST /api/characters/:id/qianlong/regenerate
 * 框架珠确保/重建（TD-A2·编辑器「重新生成框架」按钮与手工补生共用）
 * body: { saveId*, force=false }——force=true 强制重建（只拆 pristine 骨架·填肉框架与事件珠不触碰）
 */
router.post('/:id/qianlong/regenerate', qianlongAuthGuard, validateBody(qianlongSchemas.regenerateFramework), async (req, res) => {
  try {
    // ★P2-2：owner 解析单入口（改前写死 `Character.findById` ⇒ 玩家角色必 404 = 生成面整条不可达）
    const owner = await loadOwner(req, res);
    if (!owner) return;
    // ★P2-15：写路径核验（**先核验、后写**）——雷定音理由：本批初衷是"**不给幻影档写东西**"，
    //   P2-14 只堵了**读面**。★哨兵档 `__template__` 在 `runVerifySave` 内**豁免**（不得误伤·
    //   模板层语义 B 缓议不动）⇒ 本端点原有的哨兵旁路（下方 `if (saveId === TEMPLATE_SAVE_ID)`）逐字不变。
    const v = await runVerifySave(owner, req);
    if (!v.ok) return verifySaveFail(res, owner, v);
    const character = owner.doc;
    const { saveId, force, referenceSaveId, fromSync } = req.body;
    // ★P2-8·D2：玩家角色（UserCharacter）无 gameId ⇒ 存档级取（本函数内 gameIdOf 已封装）
    const gameId = owner.doc.gameId || req.body.gameId || null;

    // ★TD-FACTIONREL-TL3（令 §三-6/§九.3·**数据安全闸**）：势力分流插在 runVerifySave 之后、哨兵旁路之前。
    //   不分流而走原角色链 ⇒ `ensureFrameworkBeads({character: faction文档})` 读不到 mingPan.birthTime ⇒
    //   force=true 时 planFrameworkRegen(existing, []) **拆光势力 pristine 骨架且零产出**（P1 §一-B-e 实测）。
    if (owner.ownerType === ownerResolver.OWNER_TYPE_FACTION) {
      // ★TL-6（W2·T2 渐进改道·faction 支翻面）：faction + 哨兵档 ⇒ **模板态分流**（照角色哨兵旁路 `TEMPLATE_SAVE_ID` 分流（原 :1199-1226）
      //   先形——不走 UserSave 查找·哨兵非 UserSave 必 404）；「势力过去=从立宗到故事开场」——
      //   锚=foundingTime（ensureFactionTemplateBeads 内建）·gameTime=calendar.startTime（T1 定音·E5 同构）。
      if (saveId === QianlongService.TEMPLATE_SAVE_ID) {
        const anc = await resolveTemplateAnchor({ ownerDocGameId: owner.doc.gameId, referenceSaveId, bodyGameId: req.body.gameId });
        if (!anc.tplGameTime) return ResponseUtil.error(res, '无历法起点 gameTime（calendar.startTime 缺失——请先在设置配置历法）', 400);
        const tplResult = await QianlongService.ensureFactionTemplateBeads({
          faction: owner.doc, gameId: anc.tplGameId, gameTime: anc.tplGameTime, force: !!force, origin: '编辑器'
        });
        if (anc.refFallback) tplResult.referenceFallback = anc.refFallback;   // 回落留痕（结果条/对账可见）
        return ResponseUtil.success(res, tplResult);
      }
      const save = await UserSave.findById(saveId).select('gameId data.worldState.gameTime').lean();
      if (!save) return ResponseUtil.error(res, '存档不存在: ' + saveId, 404);
      const factionGameTime = save?.data?.worldState?.gameTime || null;
      if (!factionGameTime) return ResponseUtil.error(res, '存档缺 gameTime，无法计算时间深度', 400);
      // 散修/无 foundingTime ⇒ 服务层回 skipped（合法终态·透传不 400·qianlongService.js `ensureFactionFrameworkBeads` 散修/无锚守卫（原 :1326-1334））
      const factionResult = await QianlongService.ensureFactionFrameworkBeads({
        faction: owner.doc, gameId: owner.doc.gameId || save.gameId, saveId,
        gameTime: factionGameTime, force: !!force, origin: '编辑器'
      });
      return ResponseUtil.success(res, factionResult);
    }

    // ★TD-FACTIONREL-TL4（令 §三 TL-4a-3 + §九 增-②·**数据安全闸**）：天下大势分流——插在 faction 分流块
    //   之后、哨兵旁路之前（world 无文档 ⇒ `ensureFrameworkBeads({character: 合成doc})` 读不到
    //   mingPan.birthTime ⇒ force=true 时 planFrameworkRegen(existing, []) **拆光 pristine 骨架且零产出**，
    //   与 faction 同族陷阱）。
    //   ★增-②：`ensureWorldFrameworkBeads` 对 `!gameTime` **不设防**（generateWorldFrameworkBeads 返 []
    //     ⇒ force 支同样拆光零产出）⇒ 「存档缺 gameTime ⇒ 400」分支是**数据安全闸**，不是可选礼貌。
    if (owner.ownerType === ownerResolver.OWNER_TYPE_WORLD) {
      // ★TL-6（W2·T2 渐进改道·world 支翻面）：world + 哨兵档 ⇒ **模板态分流**（同 faction·照角色哨兵旁路先形）；
      //   「天下过去=从原点到开场」——锚=世界原点（ensureWorldTemplateBeads 内建·恒有）·gameTime=startTime（T1/T5）。
      //   ★world 合成 doc 无 gameId ⇒ 书号全靠请求 body（编辑器恒带·`regenerate.js` `QEApi.regenerate`（原 :16））/参照档回落。
      if (saveId === QianlongService.TEMPLATE_SAVE_ID) {
        const anc = await resolveTemplateAnchor({ ownerDocGameId: owner.doc.gameId, referenceSaveId, bodyGameId: req.body.gameId });
        if (!anc.tplGameTime) return ResponseUtil.error(res, '无历法起点 gameTime（calendar.startTime 缺失——请先在设置配置历法）', 400);
        // ★TL-6 修正（2026-09-20 真活实测·F-TL6-2）：resolveTemplateAnchor 照角色先形 refSave 优先——
        //   T5 定音 world 模板=**开场种子@startTime（钟不随档摆）**·若参照档 gameTime 超前于 startTime
        //   会超造活历快照。world 支覆盖为 startTime 钉死锚——仅 body 显式带 gameTime 时尊重作者指定。
        //   ★种子规模由历法 startTime 配置决定：生产配置 1270000 岁（127 万年史前史）⇒ 168 颗；
        //   测试 fixture startTime=3421 ⇒ 40 颗——勿把测试口径当生产预期（本轮实测反转教训）。
        let tplGameTime = anc.tplGameTime;
        if (!req.body.gameTime) {
          const TimeEngine = require('../services/timeEngine');
          tplGameTime = (await TimeEngine.getCalendar(anc.tplGameId))?.startTime || tplGameTime;
        }
        const tplResult = await QianlongService.ensureWorldTemplateBeads({
          gameId: anc.tplGameId, gameTime: tplGameTime, force: !!force, origin: '编辑器'
        });
        if (anc.refFallback) tplResult.referenceFallback = anc.refFallback;   // 回落留痕（结果条/对账可见）
        return ResponseUtil.success(res, tplResult);
      }
      const save = await UserSave.findById(saveId).select('gameId data.worldState.gameTime').lean();
      if (!save) return ResponseUtil.error(res, '存档不存在: ' + saveId, 404);
      const worldGameTime = save?.data?.worldState?.gameTime || null;
      if (!worldGameTime) return ResponseUtil.error(res, '存档缺 gameTime，无法计算时间深度', 400);
      // world 无文档 ⇒ gameId 由请求带（编辑器恒带）·回落 save.gameId（P1 §二-15·签名无 owner 参）
      const worldResult = await QianlongService.ensureWorldFrameworkBeads({
        gameId: req.body.gameId || save.gameId, saveId,
        gameTime: worldGameTime, force: !!force, origin: '编辑器'
      });
      return ResponseUtil.success(res, worldResult);
    }

    // ★TD-20261108-YINGWU-Y3（件③·令 §三.3）：**应物分流**——插在 world 分流块之后、哨兵旁路之前。
    //   入口 = `/api/characters/:id/qianlong/regenerate?ownerType=object`（**不造新前缀**·与 A 案口径一致·令 §三.3）。
    //   ★不分流而走原角色链 ⇒ `ensureFrameworkBeads({character: object 文档})` 读不到 `mingPan.birthTime`
    //     ⇒ force 时 planFrameworkRegen(existing, []) **拆光 pristine 骨架且零产出**（与 faction/world 同族陷阱）。
    //   ★档位分派（world 凝缩/角色级/随剑）全在 `ensureObjectFrameworkBeads` 内（判据只一处·判例㉑），本处不复制。
    if (owner.ownerType === ownerResolver.OWNER_TYPE_OBJECT) {
      // 模板态：锚=物自身 birthTime·gameTime 缺省=历法起点（calendar.startTime·E5 修订同构）
      if (saveId === QianlongService.TEMPLATE_SAVE_ID) {
        const anc = await resolveTemplateAnchor({ ownerDocGameId: owner.doc.gameId, referenceSaveId, bodyGameId: req.body.gameId });
        if (!anc.tplGameTime) return ResponseUtil.error(res, '无历法起点 gameTime（calendar.startTime 缺失——请先在设置配置历法）', 400);
        const tplResult = await QianlongService.ensureObjectFrameworkBeads({
          object: owner.doc, gameId: anc.tplGameId, saveId, gameTime: anc.tplGameTime, force: !!force, origin: '编辑器'
        });
        if (anc.refFallback) tplResult.referenceFallback = anc.refFallback;   // 回落留痕（结果条/对账可见）
        return ResponseUtil.success(res, tplResult);
      }
      const objectSave = await UserSave.findById(saveId).select('gameId data.worldState.gameTime').lean();
      if (!objectSave) return ResponseUtil.error(res, '存档不存在: ' + saveId, 404);
      const objectGameTime = objectSave?.data?.worldState?.gameTime || null;
      // ★数据安全闸（与 world 同族理由）：object 侧无 gameTime ⇒ 生成器 0 珠、force 同样拆光零产出
      if (!objectGameTime) return ResponseUtil.error(res, '存档缺 gameTime，无法计算时间深度', 400);
      const objectResult = await QianlongService.ensureObjectFrameworkBeads({
        object: owner.doc, gameId: owner.doc.gameId || objectSave.gameId, saveId,
        gameTime: objectGameTime, force: !!force, origin: '编辑器'
      });
      return ResponseUtil.success(res, objectResult);
    }

    // TD-B2·B2-06（M4 必改）：哨兵旁路——模板层重建不经 UserSave 查找（哨兵非 UserSave 必 404）。
    // E5 修订（2026-09-02 雷定音）：缺省锚=**世界历法起点**（calendar.startTime·与开档同源）；
    // referenceSaveId=编辑器显式工具（看她在某档时刻的样子）；残档/异机档失效→回落历法起点（勿 400）。
    let gameTime = null;
    if (saveId === QianlongService.TEMPLATE_SAVE_ID) {
      let refSave = null;
      let refFallback = null;
      if (referenceSaveId) {
        refSave = await UserSave.findById(referenceSaveId).select('gameId data.worldState.gameTime').lean();
        if (!refSave) refFallback = referenceSaveId;   // 失效参照档→回落历法起点（留痕）
      }
      // ★P2-8：模板层 gameId（玩家侧 owner 文档无 gameId ⇒ 参照档 gameId / 请求 gameId 依序回落）
      const tplGameId = gameId || refSave?.gameId || req.body.gameId || null;
      gameTime = refSave?.data?.worldState?.gameTime || null;
      if (!gameTime) {
        const TimeEngine = require('../services/timeEngine');
        const calendar = await TimeEngine.getCalendar(tplGameId);
        gameTime = calendar?.startTime || null;
        if (!refSave && referenceSaveId && !refFallback) refFallback = referenceSaveId;
      }
      if (!gameTime) return ResponseUtil.error(res, '无历法起点 gameTime（calendar.startTime 缺失——请先在设置配置历法）', 400);
      const result = await QianlongService.ensureFrameworkBeads({
        character, gameId: tplGameId, saveId, gameTime, force: !!force,
        ownerType: owner.ownerType, origin: '编辑器'
      });
      if (refFallback) result.referenceFallback = refFallback;   // 回落留痕（结果条/对账可见）
      return ResponseUtil.success(res, result);
    }

    const save = await UserSave.findById(saveId).select('gameId data.worldState.gameTime').lean();
    if (!save) return ResponseUtil.error(res, '存档不存在: ' + saveId, 404);
    gameTime = save?.data?.worldState?.gameTime || null;
    if (!gameTime) return ResponseUtil.error(res, '存档缺 gameTime，无法计算时间深度', 400);
    const result = await QianlongService.ensureFrameworkBeads({
      character, gameId: gameId || save.gameId, saveId, gameTime, force: !!force,
      ownerType: owner.ownerType, origin: '编辑器'
    });
    // TD-B2·B2-22：S51-同步对账针（编辑器「同步到当前档」=regenerate+fromSync·账面：换骨架/保血肉/新增）
    if (fromSync) {
      const { probe } = require('../utils/probeLogger');
      probe('S51-同步对账', `档=${saveId} 角色=${owner.name} 换骨架=${result.deleted || 0} 保血肉=${result.preserved || 0} 新增=${result.created || 0}`);
    }
    return ResponseUtil.success(res, result);
  } catch (err) {
    Logger.error('[QianlongRoute] POST regenerate 失败:', err);
    return ResponseUtil.error(res, '框架珠重建失败: ' + err.message, 500);
  }
});

/**
 * @POST /api/characters/:id/qianlong/sync-template
 * 模板→档内同步（TD-B2·B2-16/B2-22·E2 显式同步）——补缺+刷 pristine 骨架+保血肉（E4 档内自演化优先）
 * body: { saveId* }（真实档；哨兵值 400）
 */
router.post('/:id/qianlong/sync-template', qianlongAuthGuard, validateBody(qianlongSchemas.syncTemplate), async (req, res) => {
  try {
    const owner = await loadOwner(req, res, { lean: true });   // ★P2-2 单入口
    if (!owner) return;
    const { saveId } = req.body;
    // ★P2-15：写路径核验（**先核验、后写**）——不合规 ⇒ **400 + (ii)**，**不落一颗珠**
    //   （改前：幻影档会把模板珠**真的**同步进去 = 污染·判例⑯ 接线了≠接在生产链上）。
    const v = await runVerifySave(owner, req);
    if (!v.ok) return verifySaveFail(res, owner, v);
    // ★TL-6（W5·T2 渐进改道首翻端点）：world 闸**拆除**——天下大势模板层已开通（W2/W3），
    //   显式同步对 faction/world 合法（E2·照角色侧同链）； faction 支此前无闸·行为不变。
    if (saveId === QianlongService.TEMPLATE_SAVE_ID) {
      // ★哨兵护栏对价（W8·令 §3.4）：同步目标须真实档——模板层无需自同步（全 ownerType 保留·400 仍在）
      return ResponseUtil.error(res, '同步目标是真实档——模板层无需自同步', 400);
    }
    const { gameId } = await gameIdOf(owner, req, v);   // ★P2-12：返回值改 `{gameId,state}`（本端点无 400 文案·行为不变）
    const result = await QianlongService.syncTemplateToSave({
      gameId, saveId, ownerId: owner.ownerId, ownerType: owner.ownerType, dryRun: req.body?.dryRun === true
    });
    return ResponseUtil.success(res, result);
  } catch (err) {
    Logger.error('[QianlongRoute] POST sync-template 失败:', err);
    return ResponseUtil.error(res, '模板同步失败: ' + err.message, 500);
  }
});

/**
 * @GET /api/characters/:id/relationships?saveId=xxx
 * 关系标签索引视图（对象映射派生 + 爻变珠展开摘要 + 幂等重建兜底条目·M4）
 */
router.get('/:id/relationships', qianlongAuthGuard, async (req, res) => {
  try {
    const owner = await loadOwner(req, res, { lean: true });   // ★P2-2 单入口
    if (!owner) return;
    const character = owner.doc;
    const saveId = req.query.saveId;
    if (!saveId) return ResponseUtil.error(res, 'saveId 参数不能为空（存档隔离）', 400);
    // ★P2-12：同上（归因三态·判例㉒）；缺参形态的 saveId 即便带 gameId 也不得拿去查珠（同 GET :id/qianlong）
    const g = await gameIdOf(owner, req);
    if (!g.gameId) return ResponseUtil.error(res, noBookMessage(owner, g), 400);
    if (!isUsableId(saveId)) return ResponseUtil.error(res, 'saveId 参数不能为空（存档隔离）', 400);
    const gameId = g.gameId;

    const tags = character.relationshipTags || [];
    // 爻变珠展开摘要（标签→珠展开·定音②）
    const beadIds = tags.map(t => t.yaobianBeadId).filter(Boolean);
    // ★2026-11-16（RELDATA 事件珠正轨补·yaobianBead 解析回链）：
    //   卡（全局）挂的是**模板层 entryId**，而档内副本是物化新 id（`materializedFrom` 回指模板）——
    //   只按 `entryId` 精确查 ⇒ 任何档都解不出（`yaobianBead` 恒 null·先例全员同形态）。
    //   ⇒ 查询加 `materializedFrom` 回链：档内物化副本按**模板 entryId** 归并进图（同源只留一份）。
    const beads = beadIds.length
      ? await ChronicleV2.find({ saveId, $or: [{ entryId: { $in: beadIds } }, { materializedFrom: { $in: beadIds } }] }).select('entryId materializedFrom summary ageTag layerType').lean()
      : [];
    const beadMap = new Map();
    for (const b of beads) {
      beadMap.set(b.entryId, b);
      if (b.materializedFrom && !beadMap.has(b.materializedFrom)) beadMap.set(b.materializedFrom, b);
    }
    // ★P2-7（D3 定音）：手填标签（`yaobianBeadId` 为空）退化为**补记**——视图显式标 `manual`
    //   （与"珠子派生"标签视觉/语义可区分）。★**不伪造珠、不改原文**（定音 D3 逐字要求）。
    const view = tags.map(t => ({
      tag: t.tag,
      targetCharId: t.targetCharId,
      detail: t.detail || '',
      manual: !t.yaobianBeadId,                       // P2-7：补记标记（UI 标注用）
      derived: !!t.yaobianBeadId,                     // 与 NPC 侧同构：non-empty = 由珠子派生
      yaobianBead: t.yaobianBeadId && beadMap.has(t.yaobianBeadId)
        ? { entryId: t.yaobianBeadId, summary: beadMap.get(t.yaobianBeadId).summary, ageTag: beadMap.get(t.yaobianBeadId).ageTag }
        : null
    }));

    // 幂等重建兜底（M4）：按 yaobian 珠补视图缺失条目（不回写·只视图补·_reconstructed 标记）
    const taggedBeadIds = new Set(tags.map(t => t.yaobianBeadId).filter(Boolean));
    const allYaoBeads = await ChronicleV2.find({
      gameId, saveId, ownerType: owner.ownerType, ownerId: owner.ownerId, eventType: 'yaobian'
    }).select('entryId summary ageTag targetCharIds').lean();
    const reconstructed = allYaoBeads.filter(b => !taggedBeadIds.has(b.entryId)).map(b => ({
      tag: '（未标）',
      targetCharId: (b.targetCharIds || [])[0] || '',
      detail: b.summary || '',
      yaobianBead: { entryId: b.entryId, summary: b.summary, ageTag: b.ageTag },
      _reconstructed: true
    }));

    // ★TD-20261124-RELIDPAIR-VIEW（丙案）：旧三键原样保留，只追加只读关系对投影。
    const pairView = await relationshipPairViewService.loadPairView({ owner, saveId, gameId });
    const pm = pairView.relationshipPairMeta;
    safeProbe('关系对-视图', `角色=${owner.name || owner.ownerId} 对=${pm.pairCount} 出=${pm.outgoingCount} 入=${pm.incomingCount} 解=${pm.resolvedBeadCount} 模板兜底=${pm.templateFallbackBeadCount} 档内空链=${pm.saveCopyEmptyLinkCount}`);

    return ResponseUtil.success(res, {
      characterId: owner.ownerId, ownerType: owner.ownerType, name: owner.name,
      relationships: view, reconstructed, tagsCount: tags.length,
      ...pairView
    });
  } catch (err) {
    Logger.error('[QianlongRoute] GET relationships 失败:', err);
    return ResponseUtil.error(res, '关系索引查询失败: ' + err.message, 500);
  }
});

/**
 * @GET /api/characters/:id/qianlong/gaps?saveId=xxx
 * ★TD-QIANLONG-GAPS（2026-09-13·雷定音「先做基础的部分」）：潜龙珠**缺口盘点**（**只读**）。
 *
 * ── 病（研究结论·2026-09-13 真机实测）────────────────────────────────────────────
 *   模板层 4931 颗框架珠里 4891 颗是骨架，但按 `qianlong-flesh-fill` 的判例纪律
 *   「只补有依据的层·无依据不编造」，可写的**只有有事件宿主的那几层**（实测全库**仅 10 层**有依据）。
 *   ⇒ 「哪些层该补 / 哪些层该张空」是唯一判据，而它此前**只活在 skill 正文的一段 JS 片段里**，
 *     每次补写都要人肉复刻前端换算函数 ⇒ 本条把它搬进工程（判据唯一化·判例㉑）。
 *
 * ── 药 ──────────────────────────────────────────────────────────────────────
 *   · **只读**：仅 `find` + 纯函数 `QianlongService.computeQianlongGaps`，零写入、零 embedding、零 AI 调用。
 *   · **不新增判据**：换算/跨度/骨架判定全部复用 `config/time-hierarchy` 与 `qianlongService` 既有实现。
 *   · 鉴权与归属解析与其余 7 个 qianlong 端点**同一条守卫**（`qianlongAuthGuard` + `loadOwner` + `gameIdOf`），
 *     不另立一套（判例㉑）。
 *   · 事件珠 = 框架珠的**补集**（与 GET /:id/qianlong 的分组判据逐字同法），不另写第二套分层判据。
 */
router.get('/:id/qianlong/gaps', qianlongAuthGuard, async (req, res) => {
  try {
    const owner = await loadOwner(req, res, { lean: true });
    if (!owner) return;
    const saveId = req.query.saveId;
    if (!isUsableId(saveId)) return ResponseUtil.error(res, 'saveId 参数不能为空（存档隔离）', 400);
    const g = await gameIdOf(owner, req);
    if (!g.gameId) return ResponseUtil.error(res, noBookMessage(owner, g), 400);

    // 与 GET /:id/qianlong 同一条查询（同一 ownerType/saveId/qianlong 过滤）·只多取 source/flesh 供骨架判定
    const beads = await ChronicleV2.find({
      gameId: g.gameId, saveId, ownerType: owner.ownerType, ownerId: owner.ownerId, qianlong: true
    }).select('entryId layerType layer ageTag summary flesh source eventType spacetime').lean();

    const isEvent = b => b.eventType === 'yaobian';
    const FRAMEWORK_LAYERS = ['cycle', 'epoch', 'origin', 'era', 'year'];   // 与 GET /:id/qianlong 同表
    const isFrameworkBead = b => !isEvent(b) && FRAMEWORK_LAYERS.includes(b.layerType);
    const gaps = QianlongService.computeQianlongGaps({
      frameworkBeads: beads.filter(isFrameworkBead),
      eventBeads: beads.filter(b => !isFrameworkBead(b))                     // ★补集（穷举·非"只认 yaobian"）
    });

    if (req.query.from === 'editor') {
      const { probe } = require('../utils/probeLogger');
      probe('QL-GAPS-盘点', `角色=${owner.name} saveId=${saveId} 框架珠=${gaps.counts.frameworkTotal} 仍骨架=${gaps.counts.frameworkPristine} 有依据层=${gaps.counts.evidenceLayers} 可写=${gaps.counts.writableLayers} 无依据层=${gaps.counts.noEvidenceLayers} 孤儿事件=${gaps.counts.orphanEvents}`);
    }

    return ResponseUtil.success(res, {
      characterId: owner.ownerId, ownerType: owner.ownerType, name: owner.name, saveId,
      ...gaps
    });
  } catch (err) {
    Logger.error('[QianlongRoute] GET qianlong/gaps 失败:', err);
    return ResponseUtil.error(res, '缺口盘点失败: ' + err.message, 500);
  }
});

module.exports = router;
