/**
 * ScenePath 工具函数集（Task-SCENE-01 新增）
 *
 * 职责：
 * - 场景路径解析（parent/child/depth）
 * - 最小凝练单元判定
 * - 纯工具函数，不依赖外部 Service，便于独立测试
 *
 * 设计原则：
 * - 路径操作只做字符串计算，不查数据库
 * - 需要查库的函数（如 getChildSceneIds）由调用方传入 Model
 */

const Logger = require('./logger');

/**
 * 场景凝练周期配置
 * depth -> { period, unit, childDepth, label }
 *
 * ★D-8 义①（2026-09-30 已批：**不改代码·加注**）：本表 `label` 列是**派生列·非权威**：
 *   · 权威根 = `config/time-hierarchy.js` 的 `LAYER_ORDER` + `TIME_HIERARCHY.LAYER_NAMES`
 *     （权威声明 = `docs/会典/66-世界数据治理层/04-天象与世界状态治理.md §3.2.1`）；
 *   · 本表 6/6 与 `LAYER_LABEL_BY_NUM[targetLayer]` **逐键同值**（实取对拍）⇒ **可派生**，
 *     今日手写只为可读性；**权威加/改层时本列须同改**。
 *   · ★`label` 列**运行时零消费**（全仓仅 `tests/test-scenePath-unit.js:396-424` 把它作为
 *     `getSceneCondensationConfig()` 的**整对象断言**的一部分读取）⇒ 改派生 = **行为不变但零收益**，
 *     故本批 (候裁⑦) **不改结构、只加注**（判例 ④-21 可见性 / ④-42 反事实打不中目标支）。
 *
 * ★★Q3-1 落锤注记（2026-11-15 雷裁·`TD-20261115-REG4-GOV` 批③·`WATCH-20261115-REG4` §案③）：
 *   本表的 `targetLayer` 是**各 depth 自己的目标层**（凝练节奏：6→日 5→月 4→年…），
 *   **与「上达珠的层语义」无关**——上达珠**保持子珠原 layer**（`condenserQueue._escalateToParentScene`
 *   ·归藏 `Task-SCENE-01:291-293` 原典「以便父场景在同级凝练中将其作为原料」），这是设计、不是残缺。
 *   ★当年「放行上达珠入父源池」的诉求已由 **childDepth 支直读子女自有珠**实质替代
 *   （scene 甲案 2026-11-15·L3 实证在产）；若再放行 esc 入池，副本与原件同料双份进池 = 新病。
 *   ⇒ **Q3-1（保持同层 vs 逐层升高·2026-10-07 起候裁）正式关闭：保持同层 = 现状即定音。**
 */
const SCENE_CONDENSATION_CONFIG = {
  6: { period: 12, unit: 'hour', childDepth: null, label: '日', targetLayer: 2 },    // 雅阁/洞府：12辰→1日
  5: { period: 30, unit: 'day', childDepth: 6, label: '月', targetLayer: 3 },       // 野味轩/铁匠铺：30日→1月
  4: { period: 12, unit: 'month', childDepth: 5, label: '年', targetLayer: 4 },      // 坊市/外门：12月→1年
  3: { period: 30, unit: 'year', childDepth: 4, label: '世', targetLayer: 5 },       // 落星剑宗：30年→1世
  2: { period: 12, unit: 'era', childDepth: 3, label: '运', targetLayer: 6 },       // 北寒落星丘：12世→1运
  1: { period: 30, unit: 'cycle', childDepth: 2, label: '会', targetLayer: 7 }       // 大荒九丘：30运→1会
};

/**
 * 获取场景的 depth
 * 优先使用作者显式标记的 scene.depth，否则从 sceneId 路径推导
 *
 * @param {Object} scene - SceneModel 对象（需包含 depth 和 sceneId）
 * @returns {Number} depth 层级（1-9）
 */
function getSceneDepth(scene) {
  if (!scene) return 0;

  // ① 优先使用作者显式标记的 depth
  if (typeof scene.depth === 'number' && scene.depth >= 1 && scene.depth <= 9) {
    return scene.depth;
  }

  // ② 自动推导：sceneId 路径段数
  // 例：dahuang/jiuqiu/beihan/luoxing/fangshi/yeweixuan = 6 段
  // 注意：world 根（第一段）计入，与方案 B.1 的 depth 定义一致
  if (scene.sceneId) {
    const depth = scene.sceneId.split('/').length;
    return Math.max(1, Math.min(9, depth));
  }

  return 0;
}

/**
 * 获取父场景 ID
 * 例：dahuang/jiuqiu/beihan → dahuang/jiuqiu
 *
 * @param {String} sceneId - 场景路径 ID
 * @returns {String|null} 父场景 ID，无父场景返回 null
 */
function getParentSceneId(sceneId) {
  if (!sceneId || typeof sceneId !== 'string') return null;
  const parts = sceneId.split('/');
  if (parts.length <= 1) return null;
  parts.pop();
  return parts.join('/');
}

/**
 * 获取"同层祖先链"（含自身）——★TD-20261001-MAINSTEP1 件①「源池按场景+日归并」的**归并键本体**
 *
 * 口径（★与 `SCENE_CONDENSATION_CONFIG` 同表推导·**不新造概念**）：
 *   · 六层表（`:29-36`）把 depth（1~6）与 targetLayer（7~2）**一一对应**：
 *     `6→2 日` · `5→3 月` · `4→4 年` · `3→5 世` · `2→6 运` · `1→7 会`；
 *   · 本函数**只收"同 targetLayer"的祖先** ⇒ 该表在**凝练层**上退化为一枚线性序
 *     （`depth 越大 ⇒ targetLayer 越小 ⇒ 越"辰/日级"`）⇒ "同层祖先" = **自 depth 递减到
 *     遇到第一个不同 targetLayer 为止**的那一串。
 *
 * ⇒ ★"同一个场景族、且凝练层相同"的祖先集合 = **并集被限定为同一层**：
 *   不同层（如 depth 6 与其 depth 5 父）**必不混入**——父场景的月凝练原料是子场景的**上达珠**，
 *   不是子场景自己的 L1 珠（`condenserQueue._handleSceneConsolidate` 的 `config.childDepth` 支）。
 *   ★这条约束不是保守，是**防止跨层重复喂料**；写它 = 让未来场景树加深时不需再改一次
 *   （判例 ⑤-18「按事故面覆盖，不按上次事发地」）。
 *
 * ★今天（2026-10-01 实取 `galgame.chronicle-v2`）：scene 珠 ownerId 段数只有 **5 与 6**
 *   ⇒ depth 6 → targetLayer 2（**无同层更浅祖先**）· depth 5 → targetLayer 3（**无同层更浅祖先**）
 *   ⇒ 本函数**恒返回 `[自身]`** ⇒ 件①对存量是**惰性改动**（见施工回执 §一 的"零 delta 对拍"）。
 *   ★但它是件的**正身**：一旦场景树出现 depth 7 及以上（六层表外**无 targetLayer**，故会被本函数过滤掉
 *   —— 那些深度的珠子按现表**根本没有** targetLayer，改动前也永远不会被任何日任务取到）。
 *
 * @param {String} sceneId - 场景路径 ID（如 `dahuang/jiuqiu/qingqiu/luoxing/shantang/chufang`）
 * @returns {String[]} 同层祖先 ID，**自深到浅**，`[0]` 恒为 `sceneId` 自身；入参非法 ⇒ `[]`
 */
function getSameLayerAncestors(sceneId) {
  if (!sceneId || typeof sceneId !== 'string') return [];
  const parts = sceneId.split('/');
  const tl = SCENE_CONDENSATION_CONFIG[parts.length]
    ? SCENE_CONDENSATION_CONFIG[parts.length].targetLayer
    : null;
  if (tl === null) return [];   // ★表外深度：本表**没有**该深度的凝练层 ⇒ 不归并入任何层
  const out = [];
  for (let i = parts.length; i >= 1; i--) {
    const cfg = SCENE_CONDENSATION_CONFIG[i];
    if (!cfg || cfg.targetLayer !== tl) break;   // ★遇到不同层即止（"同层"的判据只此一处）
    out.push(parts.slice(0, i).join('/'));
  }
  return out;
}

/**
 * 获取子场景 ID 列表（需查库）
 *
 * @param {Object} SceneModel - mongoose Scene 模型
 * @param {String} gameId - 游戏 ID
 * @param {String} parentSceneId - 父场景 ID
 * @param {Number} childDepth - 子场景目标 depth
 * @returns {Promise<String[]>} 子场景 sceneId 列表
 */
async function getChildSceneIds(SceneModel, gameId, parentSceneId, childDepth) {
  if (!SceneModel || !gameId || !parentSceneId) return [];

  // 子场景的 sceneId 必须是 parentSceneId + "/xxx"（仅多一段）
  const regex = new RegExp('^' + parentSceneId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/[^/]+$');

  const query = { gameId, sceneId: regex };
  if (typeof childDepth === 'number') {
    query.depth = childDepth;
  }

  try {
    const scenes = await SceneModel.find(query).select('sceneId').lean();
    return scenes.map(s => s.sceneId);
  } catch (err) {
    Logger.warn('[ScenePath] 查询子场景失败:', err.message);
    return [];
  }
}

/**
 * ★★TD-20261116-SM67 甲案（雷裁·「坊市就是星落镇·平层于落星剑宗」·WATCH-20261116-SM67-XUANYUANTIAN）：
 * 按 **parentRef 权威树**查子场景（凝练链的父子料源解析——层级语义一律 parentRef（SM-2 勘明））。
 *
 * 病（SM-6/SM-7）：`getChildSceneIds`（前缀正则）对两树错位的 14 档失效——
 *   轩辕天都前缀子=0（13 家 sceneId 不嵌 xuanyuantian 下）⇒ 年池子女支恒空；
 *   青丘前缀子缺 fangshi（坊市嵌 luoxing 下·但 parentRef=qingqiu）⇒ 世池缺坊市年料。
 * 修：凝练链（childDepth 支/事件上达/esc 上达/年路由父纳入）的父子解析换 parentRef——
 *   **前缀版 `getChildSceneIds` 不动**（召回 scope 的「地理相邻」语义保持前缀（SM-2 判据））。
 * 实测（WATCH-20261116-SM67 面②）：换 parentRef 后全库 89 个父场景里**只有 2 个集合变**
 *   （xuanyuantian 0→13 ✓·qingqiu 9→10 补回 fangshi ✓·**皆补不损**·其余 87 逐集合同等）。
 *
 * @param {Object} SceneModel - mongoose Scene 模型
 * @param {String} gameId - 游戏 ID
 * @param {String} sceneId - 父场景 ID
 * @param {Number} [depth] - 子场景目标 depth（可选·不传则不过滤）
 * @returns {Promise<String[]>} 子场景 sceneId 列表（parentRef 权威树）
 */
async function getChildrenByParentRef(SceneModel, gameId, sceneId, depth) {
  if (!SceneModel || !gameId || !sceneId) return [];
  const query = { gameId, parentRef: sceneId };
  if (typeof depth === 'number') query.depth = depth;
  try {
    const scenes = await SceneModel.find(query).select('sceneId').lean();
    return scenes.map(s => s.sceneId);
  } catch (err) {
    Logger.warn('[ScenePath] 按 parentRef 查询子场景失败:', err.message);
    return [];
  }
}

/**
 * 判定场景是否为最小凝练单元
 * 最小凝练单元：有卦象 / 特定标签 / 作者显式标记 / depth >= 6（兜底）
 *
 * @param {Object} scene - SceneModel 对象
 * @returns {Boolean} 是否为最小凝练单元
 */
function isMinimalCondensationUnit(scene) {
  if (!scene) return false;

  // 条件1：有显式标记 isCutoff=true → 终止层，不凝练（事件上达）
  if (scene.isCutoff === true) {
    return false;
  }

  // 条件2：有卦象配置（hexagram 存在且有名）→ 允许凝练
  if (scene.hexagram && scene.hexagram.name) {
    return true;
  }

  // 【W-B-0b Q5 封条件·雷定音 2026-08-27】原条件3（sceneTags 特定标签枚举 cave/chamber/pavilion/altar/shrine/forge
  //  ——与场景标签实际词表永不相交→永假）与原条件4（allowCondensation 字段模型不存在→永假）
  //  两条永假分支移除；「凝练语义增强」留后续批。

  // 条件3：depth 兜底（depth >= 6 允许凝练，depth < 6 上达）
  const depth = getSceneDepth(scene);
  if (depth >= 6) {
    return true;
  }

  // 默认：非最小凝练单元，事件上达父场景
  return false;
}

/**
 * 获取场景的凝练配置
 *
 * @param {Object} scene - SceneModel 对象
 * @returns {Object|null} SCENE_CONDENSATION_CONFIG 中对应配置
 */
function getSceneCondensationConfig(scene) {
  const depth = getSceneDepth(scene);
  return SCENE_CONDENSATION_CONFIG[depth] || null;
}

module.exports = {
  SCENE_CONDENSATION_CONFIG,
  getSceneDepth,
  getParentSceneId,
  getSameLayerAncestors,
  getChildSceneIds,
  getChildrenByParentRef,
  isMinimalCondensationUnit,
  getSceneCondensationConfig
};
