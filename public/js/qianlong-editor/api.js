/**
 * qianlong-editor/api.js — 五端点+drill-path 封装（TD-B V1·B10/B18）
 * 鉴权照 experience-editor.html:855-859 多 key 兜底先形（galgame_token || token || auth_token）。
 * 401 → 跳 login.html（家族惯例）。
 *
 * ★TD-PLAYERGUARD2 P2-8（2026-09-12 小地道·D4 定音「参数化现有 qianlong-editor」）：
 *   改前 7 处 URL 前缀**写死** `/api/characters/` ⇒ 指向玩家角色（`UserCharacter._id`）**必 404**
 *   （设计稿 §1.8 冒烟实证）。本版把**前缀**与**ownerType** 一并参数化（id 早已参数化·只差前缀）：
 *     · 缺省 = NPC：`base='/api/characters'` · `ownerType='character'`（**行为与改前逐字相同**）
 *     · 玩家：`QEApi.setOwner({ ownerType:'playerCharacter' })` ⇒ base 自动落 `/api/user-characters`
 *   参数由 `main.js` 从 URL（`?ownerType=` / `?base=`）读入并 `setOwner` —— 编辑器**本体零分叉**。
 */
(function () {
  'use strict';

  function getToken() {
    return localStorage.getItem('galgame_token')
      || localStorage.getItem('token')
      || localStorage.getItem('auth_token')
      || '';
  }

  async function req(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: Object.assign({ 'Content-Type': 'application/json' }, getToken() ? { 'Authorization': 'Bearer ' + getToken() } : {}),
      body: body ? JSON.stringify(body) : undefined
    });
    if (res.status === 401) { window.location.href = 'login.html'; throw new Error('未登录（401）'); }
    let json = null;
    try { json = await res.json(); } catch (e) { /* 空体容错 */ }
    if (!res.ok || (json && json.success === false)) {
      throw new Error((json && json.message) || ('HTTP ' + res.status));
    }
    return json && json.data !== undefined ? json.data : json;
  }

  // ── ★P2-8：owner 参数（唯一一处·前缀与 ownerType 同源）───────────────────────────
  // 默认值 = NPC（判例㉓「默认值就是契约」）：不带任何参数的既有入口（settings.html / 角色面板）
  // 行为与改前**逐字相同**。
  // ★P2-12（2026-09-12 雷实测抓获「gameId 缺失」）：加 **gameId**（书号）与 **缺参守卫**——
  //   改前三个 GET 既不带 gameId、也不校验 saveId，把 `undefined` 直接拼进查询串（`?saveId=undefined`）
  //   ⇒ 后端按"缺 gameId"归因 ⇒ 玩家看到「gameId 缺失」= **错误归因**（判例㉒）。
  const OWNER = { ownerType: 'character', base: '/api/characters', gameId: '', verifySave: false };

  const BASE_BY_OWNER = {
    character: '/api/characters',
    playerCharacter: '/api/user-characters',
    faction: '/api/factions',   // ★TD-FACTIONREL-TL3（2026-09-18·令 §三 TL-3b-8）：势力潜龙珠编辑面第三前缀
    world: '/api/characters'    // ★TD-FACTIONREL-TL4（2026-09-18·令 §九.2 + P1 §二-20）：天下大势走**等价路径**
                                //   （Q-2 定音：`/api/characters/world/qianlong?ownerType=world`·**不是新挂载点**）
  };

  /** 设置 owner（playerCharacter ⇒ 前缀自动落 /api/user-characters；显式 base 优先） */
  function setOwner(opts) {
    opts = opts || {};
    if (opts.ownerType) OWNER.ownerType = String(opts.ownerType);
    if (opts.base) OWNER.base = String(opts.base).replace(/\/+$/, '');
    else if (BASE_BY_OWNER[OWNER.ownerType]) OWNER.base = BASE_BY_OWNER[OWNER.ownerType];
    if (opts.gameId !== undefined) setGameId(opts.gameId);
    if (opts.verifySave !== undefined) setVerifySave(opts.verifySave);
    return { ownerType: OWNER.ownerType, base: OWNER.base, gameId: OWNER.gameId, verifySave: OWNER.verifySave };
  }

  /** ★P2-12：当前书号（`main.js` 从 URL `?game=` / localStorage 读入后统一下发，**唯一一处**） */
  function setGameId(gameId) {
    OWNER.gameId = (gameId === undefined || gameId === null) ? '' : String(gameId);
    return OWNER.gameId;
  }

  /**
   * ★P2-14·D-1（2026-09-12 小地道·雷定音「D-1 走显式标记」）：**`verifySave` 显式标记**。
   *   语义（与后端 `routes/qianlong.js` 的 `readVerifySave` **逐字同口径**）：
   *     `true` = 「本次取数声称 `saveId` 是**真实存档**，请后端就此核验」⇒ 档不存在 / 该档无 `gameId`
   *     ⇒ **响亮 400**「存档 <id> 不存在或缺少 gameId」（改前会被"请求带 gameId"短路成 **200 + 空珠串**）。
   *   ★**缺省 `false`**（判例㉓「默认值就是契约」）：NPC 入口（`settings.html` / 角色面板）不带该标记
   *     ⇒ 请求串与改前**逐字相同**；只有**玩家页入口显式带 `&verifySave=1`**（`main.js` 读 URL 下发）。
   */
  function setVerifySave(v) {
    OWNER.verifySave = v === true || v === '1' || v === 'true';
    return OWNER.verifySave;
  }

  function getOwner() {
    return { ownerType: OWNER.ownerType, base: OWNER.base, gameId: OWNER.gameId, verifySave: OWNER.verifySave };
  }

  /** ownerType 查询串（**总是显式携带**——不靠后端缺省，参数面自证） */
  function ownerQuery() { return 'ownerType=' + encodeURIComponent(OWNER.ownerType); }

  // ── ★P2-12：缺参守卫（**唯一一处**·三个 GET 共用·判例㉑ 不许按来源打补丁）────────────
  //   空 / `undefined` / `null` / 字符串 `'undefined'` / `'null'` ⇒ **不发请求**，就地抛**明确错误**，
  //   由 `main.js` 呈现为**可理解**的提示。★**不得**把后端的「gameId 缺失」文案透给用户
  //   （真因是"没选档"，不是"角色文档缺 gameId"）。
  const MISSING_SAVE_ID_ERROR = '缺少存档 id（请先在「🐉 出生档案 · 潜龙珠」面板选择一个存档——玩家珠子按存档隔离）';
  const PLACEHOLDER_SAVE_IDS = ['undefined', 'null', 'nan', 'false'];
  function requireSaveId(saveId) {
    const s = (saveId === undefined || saveId === null) ? '' : String(saveId).trim();
    if (!s || PLACEHOLDER_SAVE_IDS.indexOf(s.toLowerCase()) >= 0) throw new Error(MISSING_SAVE_ID_ERROR);
    return s;
  }

  /**
   * ★P2-12：GET 公共查询串（**唯一一处**）——`gameId` + `ownerType`。
   * 与 `regenerate`（body 带 `gameId`）**同口径**（判例㉑ 对称化：三个 GET 不再各自漏一个参数）。
   */
  function linkQuery(gameId) {
    const g = (gameId === undefined || gameId === null || gameId === '') ? OWNER.gameId : gameId;
    let q = ownerQuery();
    if (g) q += '&gameId=' + encodeURIComponent(g);
    // ★P2-14·D-1：**显式标记**（`main.js` 从玩家页入口 URL 的 `&verifySave=1` 读入后下发）。
    //   缺省 `false` ⇒ **一个字符都不加** ⇒ NPC 侧（`settings.html` / 角色面板）请求串逐字不变（H-1 面零回归）。
    if (OWNER.verifySave) q += '&verifySave=1';
    return q;
  }

  /**
   * ★P2-15（2026-09-12 小地道·雷定音「verifySave 扩到写路径」）：**写路径的标记**（**唯一一处**·
   *   四个写端点共用·判例㉑ 不许按来源打补丁）。
   *
   * 通道 = **query**（与三个 GET 的 `linkQuery` **同一通道**）——三条理由：
   *   ① `middleware/validator.js:18` 是 **`stripUnknown: true`** ⇒ 放在 **body** 里的**未声明键**
   *      会被 Joi **静默剥掉**（标记变成"看起来带上、实际没带上" = 最坏失败形态·判例㉒）；
   *   ② `qianlongSchemas.updateEventBead` 有 **`.min(2)`** 计数判据（"saveId + 至少一个业务字段"）——
   *      把标记声明进 body 会让「只带 saveId + 标记」**凭空凑够 2 键** ⇒ 悄悄拆掉空更新防线
   *      （`validators/index.js:834-836` 同族教训：`ownerType` 就是**故意不给 Joi default**）；
   *   ③ 走 query ⇒ **Joi 面零改动**、零风险，且与三个 GET **同一通道** ⇒ 后端 `readVerifySave`
   *      的 query 支是**全部写端点**的实走路径（body 支保留给未过 Joi 的调用方）。
   * ★缺省 `false` ⇒ 返回**空串** ⇒ NPC 侧写请求的 URL **一个字符都不变**（H-1 面零回归）。
   */
  function writeQuery() { return OWNER.verifySave ? '?verifySave=1' : ''; }

  /** 哨兵档 id（与 `public/js/qianlong-editor/state.js` 的 `QE.TEMPLATE_SAVE_ID` **同值**） */
  const TEMPLATE_SAVE_ID = '__template__';

  /**
   * ★P2-16·D6（2026-09-12 小地道·雷定音「**模板层带"书"维度**」）：**模板层写路径的书号**。
   *
   * ── 为什么必须由**请求**带（判例㉒ 归因诚实：这两条都取不到时后端只能说"无从确定书籍"）──────
   *   · 模板层 = 哨兵档 `__template__` ⇒ **无 `UserSave` 可推书号**（D2 的"存档级推算"在这里无档可推）；
   *   · 玩家 `UserCharacter` **无 `gameId` 字段**（D2 定音"不加字段"）⇒ owner 文档也给不出。
   *   ⇒ 不带书号 ⇒ 后端 `gameIdOf` 落 `template-no-game` ⇒ **400 (i) 子态**（技术上正确、但玩家编不了珠）。
   *
   * ── 通道 = **query**（与 `verifySave` **同一通道**·判例㉑ 不许按来源打补丁）────────────────────
   *   `qianlongSchemas.createEventBead` **未声明** `gameId` ⇒ 放 **body** 会被 `middleware/validator.js`
   *   的 `stripUnknown: true` **静默剥掉**（"看起来带上、实际没带上" = 最坏失败形态·与 P2-15 的写标记同族理由）。
   *
   * ★**缺省即契约**（判例㉓）：非玩家 / 非模板层 / 无书号 ⇒ **空串** ⇒ NPC 侧与"档内写"的请求 URL
   *   **一个字符都不变**（H-1 面零回归）。
   * @param {string} saveId 本次写入的档（`__template__` = 模板层）
   * @param {boolean} hasQuery 已拼好的查询串是否**已带** `?`（决定接 `&` 还是 `?`）
   */
  function templateGameQuery(saveId, hasQuery) {
    // ★TL-6（W6·雷 2026-09-19 T2 拆闸）：**world** 模板写同需书号——world 合成 doc **无 gameId**
    //   （哨兵归属·ownerResolver.js:139 doc={_id:'world',name:'天下'}）⇒ 不带则后端 gameIdOf 落
    //   `template-no-game` 400（faction 自带书号·带上无害对称；角色/玩家缺省行为**一字不变**）。
    if (OWNER.ownerType !== 'playerCharacter' && OWNER.ownerType !== 'world' && OWNER.ownerType !== 'faction') return '';
    if (String(saveId == null ? '' : saveId) !== TEMPLATE_SAVE_ID) return '';
    if (!OWNER.gameId) return '';
    return (hasQuery ? '&' : '?') + 'gameId=' + encodeURIComponent(OWNER.gameId);
  }

  window.QEApi = {
    setOwner,
    setGameId,
    setVerifySave,
    getOwner,
    /** 缺参守卫的出口（供 `main.js` 判"是不是缺档"给出可理解提示·**不靠字符串猜**） */
    MISSING_SAVE_ID_ERROR,
    /** 出生档案（全量直查·from=editor 触发 S50-编辑器打开针） */
    loadQianlong(characterId, saveId, gameId) {
      return req('GET', `${OWNER.base}/${characterId}/qianlong?saveId=${encodeURIComponent(requireSaveId(saveId))}&from=editor&${linkQuery(gameId)}`);
    },
    /** 关系标签索引视图（结构面·含「（未标）」兜底） */
    loadRelationships(characterId, saveId, gameId) {
      return req('GET', `${OWNER.base}/${characterId}/relationships?saveId=${encodeURIComponent(requireSaveId(saveId))}&${linkQuery(gameId)}`);
    },
    /** 新增事件珠（M4 写序：珠先写→标签后写·返回 {bead, tagWriteOk, tagMatched}）
     *  ★P2-15：**写路径带标记**（缺省 ⇒ URL 逐字不变）⇒ 幻影档 ⇒ 后端 400 且**一颗珠都不落库** */
    createEventBead(characterId, payload) {
      const saveId = payload && payload.saveId;
      return req('POST', `${OWNER.base}/${characterId}/qianlong${writeQuery()}${templateGameQuery(saveId, OWNER.verifySave)}`, Object.assign({ ownerType: OWNER.ownerType }, payload));
    },
    /** 修订事件珠（summary/detail→flesh/ageTag）★P2-15：写路径带标记 */
    updateEventBead(characterId, beadId, payload) {
      const saveId = payload && payload.saveId;
      return req('PUT', `${OWNER.base}/${characterId}/qianlong/${encodeURIComponent(beadId)}${writeQuery()}${templateGameQuery(saveId, OWNER.verifySave)}`, Object.assign({ ownerType: OWNER.ownerType }, payload));
    },
    /** 框架珠确保/重建（幂等缺省·force=true 只拆 pristine 骨架；TD-B2：referenceSaveId=E5 参照档）
     *  ★P2-15：写路径带标记（哨兵档 `__template__` 由后端豁免·不得误伤） */
    regenerate(characterId, saveId, force, referenceSaveId, gameId) {
      return req('POST', `${OWNER.base}/${characterId}/qianlong/regenerate${writeQuery()}${templateGameQuery(saveId, OWNER.verifySave)}`, {
        ownerType: OWNER.ownerType, saveId, force: !!force,
        referenceSaveId: referenceSaveId || undefined,
        // ★P2-8：玩家角色（UserCharacter）无 gameId 字段（D2 不加）⇒ 模板层重建时由前端带书号
        gameId: gameId || undefined
      });
    },
    /** TD-B2·B2-16：模板→档内同步（E2 显式同步·对账=补缺+刷骨架+保血肉）★P2-15：写路径带标记 */
    syncTemplate(characterId, saveId) {
      return req('POST', `${OWNER.base}/${characterId}/qianlong/sync-template${writeQuery()}${templateGameQuery(saveId, OWNER.verifySave)}`, { ownerType: OWNER.ownerType, saveId });
    },
    /** 钻取坐标路径（M2 防伪造：beadId 后端查珠·anchorPath=[{layer,index}] 逐层下沉·P1 层级链） */
    drillPath(characterId, saveId, beadId, depth, anchorYear, anchorPath, gameId) {
      let u = `${OWNER.base}/${characterId}/qianlong/drill-path?saveId=${encodeURIComponent(requireSaveId(saveId))}&beadId=${encodeURIComponent(beadId)}&depth=${depth}&${linkQuery(gameId)}`;
      if (anchorYear !== undefined && anchorYear !== null) u += `&anchorYear=${anchorYear}`;
      if (anchorPath !== undefined && anchorPath !== null) u += `&anchorPath=${encodeURIComponent(JSON.stringify(anchorPath))}`;
      return req('GET', u);
    },
    /** 角色列表（targetCharId 下拉数据源·B18·现役 characters CRUD 同源）
     *  ★注意：本端点**恒为世界角色**（关系对象指向 `characters`·与 owner 无关）——不随 owner 变。 */
    async loadCharacters(gameId) {
      const data = await req('GET', `/api/characters?gameId=${encodeURIComponent(gameId || '')}&limit=200`);
      const list = Array.isArray(data) ? data : (data.characters || data.items || []);
      return list.map(c => ({ id: String(c._id || c.id || c.characterId || ''), name: c.name || c.characterName || c._id }));
    },
    /**
     * ★TD-20261117-ENTITYREF 件A（雷 2026-11-17 15:51 定音 Q1/Q3）：**玩家自定义角色**列表——
     *   「对象」下拉的第二个分组（`usercharacters`·`mem_*`）。
     *   ★为什么要它：target 解析已扩到 playerCharacter（后端 `entityRefResolver`），
     *     但对象面只列 NPC ⇒ 作者**选不到玩家**（2026-11-17 实测：只能写成自指）。
     *   ★失败不阻塞：调用方 catch 后仍用 NPC 组（玩家组缺席只影响可选项·影响不到既有保存）。
     */
    async loadPlayerCharacters(gameId) {
      const data = await req('GET', '/api/user-characters');
      const list = Array.isArray(data) ? data : (data.characters || data.items || []);
      return list
        .filter(c => !gameId || !c.gameId || String(c.gameId) === String(gameId))   // 有 gameId 才收窄（D2：UC 多数无 gameId）
        .map(c => ({ id: String(c._id || c.id || ''), name: c.name || String(c._id || '') }));
    },
    /**
     * ★TD-20261114-YINGWU-QINDING-UI（批②·雷 2026-11-14 开）：应物列表——world 事件珠「涉及应物」勾选数据源。
     *   端点 `GET /api/objects`（objects.js:157·gameId 必填·只读）；**id=objectId 业务键**（钦定锚读侧认 objectId·非 _id）。
     *   载体档（带 kind 指针）名后缀「·载体」示别；取不到不阻塞（调用方 catch 兜底）。
     */
    async loadObjects(gameId) {
      const data = await req('GET', `/api/objects?gameId=${encodeURIComponent(gameId || '')}&limit=200`);
      const list = Array.isArray(data) ? data : (data.data || data.objects || data.items || []);
      return list.map(o => ({ id: String(o.objectId || ''), name: (o.name || o.objectId) + (o.kind ? '·载体' : '') })).filter(o => o.id);
    },
    /**
     * ★TD-20261018-EVENTSCENE（①c·作者笔场景锚）：场景列表——world/faction **事件珠**「发生地」
     *   选择器的数据源（`buildSceneOptionsGrouped` 按丘分组渲染·F-8 语义·单入口在 bead-editor.js）。
     *   端点 `GET /api/games/:gameId/scenes`（scenes.js·slug/_id 双解·只读）；失败由调用方兜底（留空可选）。
     */
    async loadScenes(gameId) {
      const data = await req('GET', `/api/games/${encodeURIComponent(gameId || '')}/scenes`);
      return Array.isArray(data) ? data : (data.scenes || data.items || []);
    },
    /**
     * ★TL-3 补修（2026-09-18 雷实测抓获「存档被定死了一个，不能选其他的」）：
     *   势力编辑器顶栏**档位选择器**的数据源——`GET /api/user/saves`（verifyToken·req 已带 token）。
     *   只读列表·零写；取不到不阻塞（main.js catch 兜底，当前档仍可编）。
     */
    async loadSaves(gameId) {
      const data = await req('GET', `/api/user/saves?gameId=${encodeURIComponent(gameId || '')}&limit=100`);
      const list = Array.isArray(data) ? data : (data.saves || data.items || []);
      return list.map(s => ({ id: String(s._id || ''), name: s.name || '' }));
    }
  };
})();
