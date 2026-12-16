/**
 * placeNameScanner —— 地名扫描判据（TD-20261012-PLACE-SCAN · 「按需提取」的地基）
 *
 * ── 它解决什么 ────────────────────────────────────────────────────────────────
 * 负责人 2026-10-12 定形（逐字）：
 *   「不需要把地理场景每时每刻都挂进去，也不需要给每个角色挂她应该知道什么，而是**按需提取**。」
 * ⇒ 「按需」需要一个**从玩家输入里认出地名的判据**。本模块就是那个判据。
 *
 * ── 为什么不能复用现成的分词器（★历史沿革 + **今天的正当理由**）──────────────────
 * ★**沿革（本模块的立档缘由·判例 ④-22 留痕·不得删改）**：
 *   2026-10-12 起手当时，`experienceContextBuilder._extractKeywords` 的口径是
 *   `input.match(/[\u4e00-\u9fa5]+|\d+/g)` → 滤 `length>=2` → `join('|')`
 *   ★它把**整句中文串成一个片段**：当时实取「星落镇现在怎么样」⇒ 分词结果 =
 *     **`星落镇现在怎么样`（1 个 7 字整串）** ⇒ 拿它当正则去搜珠 = **恒零命中**
 *     （这就是当时"玩家问地名，AI 什么都没查到"的**第一断**）。
 *   ⇒ ★当时**地名识别必须独立成判据**（不能寄生在分词器上）。
 * ★**订正（2026-10-16 · commit `c990bff0`）**：该判据已修为**二字滑窗**
 *   ⇒ 同句现在产出 **5 个片段**（`星落|落镇|镇现|在怎|么样`）⇒ ★**"恒零命中"这条理由已经失效**
 *     （它**不再**是本模块的存在理由；只作沿革留痕）。
 * ★**本模块今天仍然必需的理由（与分词器无关）= `:29-32` 的「长名优先 + 占位屏蔽」**：
 *   治的是**包含关系误命中** —— `北寒落星丘`（11 字）内含 `九丘`（2 字）⇒ 只做"文本包含"
 *   会让 `九丘` 在**每一句**提到"北寒落星丘"的话里误命中。
 *   ★滑窗给的是"**字对**"（`星落`/`落镇`…），**不是地名**、更**没有长名优先** ⇒ 这两件事
 *     分词器**给不了**（`星落` 会命中"星落"二字，但"星落镇"这个**地名**与"北寒落星丘"的
 *     包含关系，只有本模块的判据能处理）。
 * ⇒ ★**地名识别仍须独立成判据**（理由从"分词器恒零"换成了"分词器给不了地名与长名优先"）。
 *
 * ── 三条口径（实取数据支撑·2026-10-12）────────────────────────────────────────
 * ① **长名优先 + 占位屏蔽**（★核心·必须）：
 *    本 game 88 档实测：名字 2–11 字；★存在 **`北寒落星丘`（11 字）内含 `九丘`（2 字）** 的包含关系
 *    ⇒ 若只做"文本包含"，`九丘` 会被**每一句提到"北寒落星丘"的话**误命中。
 *    故：按**名字长度降序**扫描，命中后**把该段文本替换为占位符**（同长），后续更短的名字**不再重复命中同一段**。
 * ② **最短 3 字（主闸）+ "被长名完整包含才丢"的例外口**：
 *    2 字名里有 `茶肆`/`后院`/`里屋`/`正殿` 这类**通名**（实取 2 字名 14 个：
 *    九丘·东宫·礼部·兵部·膳堂·茶肆·驿站·寝殿·正殿·偏殿·厨房·后院·里屋·外屋）
 *    ⇒ ★**主闸默认不收 2 字名**（防通名误伤）；★例外口只在**没有被任何长名完整包含**时放行，
 *    因为**包含关系误伤只在长名真的出现在文本里时才可能发生**（`北寒落星丘` 在文中 ⇒ `九丘` 丢；
 *    不在文中 ⇒ `九丘` 认）。★代价如实登记：无长名同句时，通名（如 `后院`）会被认。
 *    ★将来若要"通名一律不认"，正确做法是**给这几档打标记/给短名配额**，而不是动 `minLen`
 *    （动 `minLen` 会把 `九丘` 一起关掉）。
 * ③ **同 gameId 唯一**：本 game 实测 **同名异档 = 0** ⇒ 名字 → 档是**唯一映射**，无需消歧。
 *    （★若有同名，按 `sceneId` 升序取第一个并记 `ambiguous:true`，由调用方决定。）
 *
 * ── 与"势力名"的关系（★本批有意只做地名）─────────────────────────────────────
 * 势力名（落星剑宗/合欢宗/大荒神朝…）**不走本扫描器**：它们已有自己的读口
 * （`Faction.find` / `getFactionPastDigest`），且"势力现状"属聚合态（三链铁律 §1.3），
 * 与"此地在哪/什么光景"不同层。★将来若要做"提到势力也给事实"，应另立判据而不是塞进本模块。
 *
 * ── ★判例式增补（2026-10-17 · TD-20261017-WORLDFACTS §七.1 P0 修订·原注不抹）──────────
 * 上方「应另立判据而不是塞进本模块」一句**已被令文修订**：势力名识别**落在本模块**，
 * 但走**同模块新开入口** `scanAndResolveFactions`（★**内部不碰地名链**——
 * `scanAndResolve` 签名与返回形状一字不动，地名锚不红）；天下类问法走**白名单词表**
 * `WORLD_QUESTION_KEYS`（★判据与逻辑分离·候雷扩词——词表是判据常量，不写死在扫描逻辑里）。
 *
 * ── 纯函数纪律 ───────────────────────────────────────────────────────────────
 * `scanPlaceNames` **零 IO、零依赖**（名单由调用方给）⇒ 可单测、可用真库名单灌。
 * `scanAndResolve` 走 `models.Scene` 读名单（★只读；带 TTL 缓存防每轮全表扫）。
 *
 * @module services/placeNameScanner
 */

'use strict';

const DEFAULT_MIN_LEN = 3;   // ★默认不收 2 字名（理由见头注 ②）
const DEFAULT_MAX_HITS = 3;  // 一次最多认几个地名（防玩家一句话点名全地图 ⇒ prompt 膨胀）
const NAMES_CACHE_TTL_MS = 5 * 60 * 1000; // 名单缓存 5 分钟（场景增删不频繁）

// ★★TD-20261017-WORLDFACTS（2026-10-17 dingyined·Q-2 白名单）：天下类问法**判据词表**——
//   ★词表 = 判据常量，**与扫描逻辑分离**（候雷扩词只改本表·雷红线不写死在逻辑里）。
//   ★词长 2-4 字 ⇒ 消费侧扫词表时**必须显式传 `minLen:2`**（否则主闸 3 字闸死「天下/大势/外面/听说」）。
//   ★误命中代价如实登记（P1 §一-1.4）：「听说」「外面」是通词 ⇒ 命中只当"玩家在问天下类问题"的**弱信号**，
//     fail-closed 由下游供给/闸门承担，扫描层不误伤即够。
const WORLD_QUESTION_KEYS = Object.freeze(['天下', '大势', '外面', '最近发生', '如今世道']);
// ★2026-10-18（雷实测抓获·收窄定音）：「听说」摘出——它太宽（「你有听说过云梦泽剑派么」
//   也会开天下段）。「听说了什么」类自然问法由「外面/最近发生/天下/大势/如今世道」覆盖。
// ★★雷 2026-10-18 红线（「我们的场景地图不是只适配一个游戏」）：**词表不写死**——本常量是
//   **默认兜底**；游戏级覆盖 = `Game.config.worldQuestionKeys`（数组·作者可配）。取词走
//   `getWorldQuestionKeys(gameId)`（单入口·带缓存）——**不得直读本常量**。

// ★★丘名短称：**从场景数据派生，不写死**（雷 2026-10-18 红线：地图场景不是只适配一个游戏——
//   写死「西极极乐丘」换一个游戏就是死规则）。
// ★派生规则：区域节点（sceneId 三段式）名前两个字=短称（西极极乐丘→西极·九丘全中）；唯一性闸（前缀冲突不挂）；
//   作者可增补/覆盖：Game.config.regionAliases（数据优先于派生）。
// ★长名优先+包含护栏白拿：「北寒落星丘」在文 ⇒ 「北寒」自动丢弃（scanPlaceNames 例外口纪律）。
function deriveRegionAliases(rows) {
  const regions = (Array.isArray(rows) ? rows : [])
    .filter((r) => String(r.sceneId || '').split('/').length === 3)
    .map((r) => String(r.sceneName || '').trim()).filter(Boolean);
  const byPrefix = new Map();
  for (const name of regions) {
    const short = name.slice(0, 2);
    if (!short || short.length < 2) continue;
    if (byPrefix.has(short) && byPrefix.get(short) !== name) byPrefix.set(short, null);
    else byPrefix.set(short, name);
  }
  const out = new Map();
  for (const [short, name] of byPrefix) if (name) out.set(short, name);
  return out;
}

// 占位符：与命中段**等长**的私有区字符（不参与任何中文匹配；只为"抹掉已认领的段"）
const OCCUPY_CHAR = '\uE000';

/**
 * ★核心：在文本里认出地名（长名优先 + 占位屏蔽）。
 *
 * @param {String} text - 玩家输入
 * @param {Array<String>} names - 候选地名（同作用域；可含重复，内部去重）
 * @param {Object} [opts]
 * @param {Number} [opts.minLen=3] - 最短名字长度（< minLen 的名字**不参与**）
 * @param {Number} [opts.maxHits=3] - 最多返回几个（0/负 = 不限）
 * @param {Boolean} [opts.keepShortNameIfLongerAbsent=true] - ★例外口：若**较长的名字未被文本命中**，
 *        则允许较短的（含 <minLen 的）名字命中。默认 **true** ——
 *        ★理由：`minLen` 的目的是**防通名误伤**（"后院起火"），而不是**禁止短名被问起**；
 *        当文本里**根本没有**长名时，一个 2 字名的命中**没有包含关系可误伤**。
 *        例：「九丘现在如何」⇒ 无长名命中 ⇒ `九丘` 可出；「北寒落星丘如何」⇒ 长名先命中占位 ⇒ `九丘` 不出。
 * @returns {Array<{name:String, index:Number, len:Number, belowMinLen:Boolean}>} 按**出现位置升序**
 */
function scanPlaceNames(text, names, opts = {}) {
  const minLen = Number.isFinite(opts.minLen) ? opts.minLen : DEFAULT_MIN_LEN;
  const maxHits = Number.isFinite(opts.maxHits) ? opts.maxHits : DEFAULT_MAX_HITS;
  const allowShort = opts.keepShortNameIfLongerAbsent !== false;
  if (typeof text !== 'string' || !text) return [];
  if (!Array.isArray(names) || !names.length) return [];

  // 候选净化：非空串 + 去重；★按长度降序（同长按字典序升序 ⇒ 结果**确定可复现**）
  const uniq = [...new Set(names.map((n) => (typeof n === 'string' ? n.trim() : '')).filter(Boolean))];
  const byLongFirst = uniq.slice().sort((a, b) => (b.length - a.length) || (a < b ? -1 : a > b ? 1 : 0));

  // 两级：先只扫 >=minLen 的（主闸）；★若一个都没命中且 allowShort ⇒ 再扫 <minLen 的（例外口）
  const primary = byLongFirst.filter((n) => n.length >= minLen);
  const secondary = allowShort ? byLongFirst.filter((n) => n.length < minLen) : [];

  const claimed = [];              // {name,index,len,belowMinLen}（主闸）
  const scan = (list, belowMinLen, work) => {
    let w = work;
    for (const name of list) {
      const at = w.indexOf(name);
      if (at < 0) continue;
      // ★位置 = 在**原文**里的位置：占位符与命中段**等长** ⇒ `at` 与原文同偏移
      claimed.push({ name, index: at, len: name.length, belowMinLen });
      // ★占位屏蔽：把已认领段替换为等长占位符 ⇒ **同一次扫描内**短名不会再咬同一段
      w = w.slice(0, at) + OCCUPY_CHAR.repeat(name.length) + w.slice(at + name.length);
    }
  };
  // ★★扫描阶段**不受 maxHits 约束**（2026-10-12 实取修红①：若在循环里按 maxHits `break`，
  //   则"谁被留下"取决于**长度降序**（长的先扫）⇒ **位置更靠前的地名会被后面的挤掉**。
  //   实取反例：`星落镇、落星剑宗、宗主书房、怜香阁…` + maxHits=3 ⇒ 星落镇@0 **被丢**，返回 4/9/14。
  //   ⇒ 正确姿势 = **先全扫 → 按出现位置排序 → 再截断**（截断属于"呈现"层，不属于"识别"层）。）
  scan(primary, false, text);

  // ★★例外口（<minLen 的短名）：★**判据 = "被长名完整包含就丢"**，而不是"用占位图挡"。
  //   实取修红②（2026-10-12）：我先实现成"让短名在**占位图**（主闸命中段抹成占位符）上扫"，
  //   以为占位符能挡住误伤 —— ★**错**：占位符只抹掉"长名自己那段"，
  //   而 `后院` 在 `星落镇的后院起火` 里**本来就在空档**（index 4）⇒ 照样命中，等于没挡。
  //   ★真正的机理：**包含关系误伤只在"长名真的出现在文本里"时才可能发生** ——
  //     · `北寒落星丘` 在文中 ⇒ 其内含的 `九丘` **必须丢**（否则每句提到北寒落星丘都误命中）；
  //     · `北寒落星丘` 不在文中 ⇒ `九丘` 命中**没有包含关系可误伤** ⇒ 该认；
  //     · `星落镇的后院起火` ⇒ `后院` 与 `星落镇` **无包含关系** ⇒ ★按此判据**应认**
  //       （它进 prompt 只是多一行"此地的后院"，属**可接受**；真正要防的是"每句都误命中"那种）。
  //   ★代价如实登记：14 个 2 字名里 12 个是**通名**（茶肆/后院/里屋/正殿/厨房/驿站/膳堂/寝殿/偏殿/东宫/礼部/兵部），
  //     它们在**无长名同句**时会被认。★若将来要"通名一律不认"，正确做法是**给这几档打标记/给短名配额**，
  //     ★**不是**放宽或收紧 `minLen`（那会把 `九丘` 一起关掉）。
  if (allowShort) {
    const primarySpans = claimed.filter((h) => !h.belowMinLen).map((h) => [h.index, h.index + h.len]);
    const coveredByPrimary = (at, len) => primarySpans.some(([s, e]) => at >= s && (at + len) <= e);
    const shortHits = [];
    for (const name of secondary) {
      const at = text.indexOf(name);            // ★在**原文**上找（丢弃位于长名内部的那种）
      if (at < 0) continue;
      if (coveredByPrimary(at, name.length)) continue;   // ★这条就是 `九丘` 的护栏
      shortHits.push({ name, index: at, len: name.length, belowMinLen: true });
    }
    // ★短名之间也做一次占位屏蔽（防同段重复认领）
    let w = text;
    for (const h of shortHits.sort((a, b) => a.index - b.index)) {
      if (w.slice(h.index, h.index + h.len) !== h.name) continue;  // 已被前一个更靠前的短名占掉
      claimed.push(h);
      w = w.slice(0, h.index) + OCCUPY_CHAR.repeat(h.len) + w.slice(h.index + h.len);
    }
  }

  // ★先按出现位置排序，**再**按 maxHits 截断
  const ordered = claimed.slice().sort((a, b) => a.index - b.index);
  return maxHits > 0 ? ordered.slice(0, maxHits) : ordered;
}

/**
 * 只读：取某 game 的候选地名（带 TTL 缓存）。
 * ★走 `models.Scene`（**只读**）；★口径 `gameId` 必须显式给（实取：`dahuang-jiuqiu-v3`，
 *   给 `dahuang` 会得到**空名单** ⇒ 静默不命中，本批暗卫已踩过一次）。
 * @param {String} gameId
 * @returns {Promise<Array<String>>}
 */
/**
 * 只读：取某 game 的候选地名包（带 TTL 缓存）——名单 + 短称别名（**数据派生·不写死**）。
 * ★走 `models.Scene`（**只读**）；★口径 `gameId` 必须显式给（实取：`dahuang-jiuqiu-v3`，
 *   给 `dahuang` 会得到**空名单** ⇒ 静默不命中，本批暗卫已踩过一次）。
 * ★别名 = `deriveRegionAliases(rows)` 派生（区域节点名前两个字·唯一性闸）
 *   + `Game.config.regionAliases` 作者覆盖（数据优先于派生·雷 2026-10-18 红线：不写死）。
 * @param {String} gameId
 * @returns {Promise<{names:Array<String>, aliases:Map<String,String>}>}
 */
async function loadSceneBundle(gameId) {
  if (!gameId) return { names: [], aliases: new Map() };
  const key = String(gameId);
  const cached = _cache.get(key);
  if (cached && (Date.now() - cached.at) < NAMES_CACHE_TTL_MS) return cached;
  const models = require('../models');
  const { Scene } = models;
  const rows = await Scene.find({ gameId: key }).select('sceneName sceneId').lean();
  const names = [...new Set(rows.map((r) => String(r.sceneName || '').trim()).filter(Boolean))];
  // ★短称别名 = 数据派生 + 作者覆盖（Game.config.regionAliases·缺省/读不到 ⇒ 纯派生）
  const aliases = deriveRegionAliases(rows);
  try {
    if (models.Game && typeof models.Game.findOne === 'function') {
      const g = await models.Game.findOne({ gameId: key }).select('config').lean();
      const overrides = g?.config?.regionAliases;
      if (overrides && typeof overrides === 'object') {
        for (const [short, canon] of Object.entries(overrides)) {
          if (short && canon && names.includes(String(canon))) aliases.set(String(short), String(canon));
        }
      }
    }
  } catch (_) { /* 作者覆盖读不到 ⇒ 纯派生（降级不阻塞） */ }
  const aliasKeys = [...aliases.keys()].filter((k) => !names.includes(k));
  const bundle = { at: Date.now(), names: [...names, ...aliasKeys], aliases };
  _cache.set(key, bundle);
  return bundle;
}

/** 兼容面（旧调用方只拿名单） */
async function loadSceneNames(gameId) {
  return (await loadSceneBundle(gameId)).names;
}

const _cache = new Map();

/**
 * 扫描 + 解析成场景档（供"按需提取"直接消费）。
 * @param {String} text - 玩家输入
 * @param {Object} p - { gameId, minLen?, maxHits? }
 * @returns {Promise<Array<{name, index, sceneId, sceneName, belowMinLen, ambiguous}>>}
 */
async function scanAndResolve(text, { gameId, minLen, maxHits } = {}) {
  const bundle = await loadSceneBundle(gameId);
  if (!bundle.names.length) return [];
  const hits = scanPlaceNames(text, bundle.names, { minLen, maxHits });
  if (!hits.length) return [];
  const { Scene } = require('../models');
  const out = [];
  for (const h of hits) {
    // ★丘名短称解析：命中别名 ⇒ 先回到正名再查库（别名=数据派生·2026-10-18 雷红线不写死）
    const canonical = bundle.aliases.get(h.name) || h.name;
    const docs = await Scene.find({ gameId, sceneName: canonical }).select('sceneId sceneName').sort({ sceneId: 1 }).lean();
    if (!docs.length) continue;   // 名单与库不一致（缓存窗内被删档）⇒ 跳过，不硬造
    out.push({
      name: h.name,
      index: h.index,
      sceneId: docs[0].sceneId,
      sceneName: docs[0].sceneName,
      belowMinLen: h.belowMinLen,
      ambiguous: docs.length > 1
    });
  }
  return out;
}

/** 测试/运维用：清名单缓存（★2026-10-17：同清势力名单缓存——同一纪律：跨用例不许串） */
function _clearCache() { _cache.clear(); _factionCache.clear(); }

// ══════════════════════════════════════════════════════════════════════════════════════════
// ★★TD-20261017-WORLDFACTS §七.1（P0 修订）：势力名扫描 = **同模块新开入口**。
//   ★内部**不碰** `scanAndResolve` 地名链（签名/形状一行不动 ⇒ 地名锚不红）；
//   ★判据纯函数 `scanPlaceNames` **零改动**——势力名单只是"另一份名单"灌进同一个纯函数
//     （长名优先/占位屏蔽/短名例外口三条纪律白拿·P1 §一-1.2）。
//   ★同 gameId 势力名唯一（`faction.js` `{gameId:1,name:1}` 唯一索引）⇒ 无需消歧。
// ══════════════════════════════════════════════════════════════════════════════════════════

const _factionCache = new Map();   // gameId → { at, rows:[{factionId, name}] }

/**
 * 只读：取某 game 的势力名单（带 TTL 缓存·与地名名单同纪律）。
 * @param {String} gameId
 * @returns {Promise<Array<{factionId:String, name:String}>>}
 */
async function loadFactionNames(gameId) {
  if (!gameId) return [];
  const key = String(gameId);
  const cached = _factionCache.get(key);
  if (cached && (Date.now() - cached.at) < NAMES_CACHE_TTL_MS) return cached.rows;
  const models = require('../models');
  // ★护栏（照 acquaintanceService 先例）：测试桩缺 Faction.find ⇒ 空名单（降级不炸——
  //   ★不得成"绿而无覆盖"遮羞布：新入口的行为锚另立 `world-facts-on-demand.test.js`）
  if (!models.Faction || typeof models.Faction.find !== 'function') return [];
  const rows = await models.Faction.find({ gameId: key }).select('name').lean();
  const list = (Array.isArray(rows) ? rows : [])
    .map((r) => ({ factionId: String(r._id || ''), name: String(r.name || '').trim() }))
    .filter((r) => r.factionId && r.name);
  _factionCache.set(key, { at: Date.now(), rows: list });
  return list;
}

/**
 * ★新入口（TD-20261017-WORLDFACTS 甲）：扫**势力名**并解析成 { factionId, name }。
 * @param {String} text - 玩家输入
 * @param {Object} p - { gameId, maxHits? }
 * @returns {Promise<Array<{factionId:String, name:String}>>} 按出现位置升序
 */
async function scanAndResolveFactions(text, { gameId, maxHits } = {}) {
  if (!gameId) return [];
  const rows = await loadFactionNames(gameId);
  if (!rows.length) return [];
  const byName = new Map(rows.map((r) => [r.name, r.factionId]));   // 同 gameId 唯一 ⇒ 无需消歧
  const hits = scanPlaceNames(text, rows.map((r) => r.name), { maxHits });
  const out = [];
  for (const h of hits) {
    const factionId = byName.get(h.name);
    if (!factionId) continue;   // 名单与库不一致（缓存窗内被删档）⇒ 跳过，不硬造
    out.push({ factionId, name: h.name });
  }
  return out;
}

// ══════════════════════════════════════════════════════════════════════════════════════════
// ★★向量语义兜底（2026-10-18 雷定音「向量作补充·不全换」）——**关键词是官道，向量是小径**：
//   关键词命中**空**时的补充召回层（「神朝那位公主」→ 大荒神朝 这类模糊指代·官道到不了）。
//   ★判据纪律（生产实测校准·bge-large-zh·2026-10-18）：**承重判据 = top1−top2 相对 margin**，
//     不是绝对分——真命中 0.541~0.731（margin 0.245~0.271）·假命中「云梦泽剑派」0.586（margin 0.001）
//     ⇒ 绝对分会把假的排在真的前面；margin 一刀两断。★双条件：score ≥ 0.40 ∧ margin ≥ 0.05。
//   ★fail-closed：未暖库 / 无 embedding key / 未达阈 ⇒ 零命中（不给不编）；
//   ★库暖 = 进程级懒 warm（名字库 ~117 条·后台异步建·暖前调用零命中——合法终态）。
//   ★不问 "全换"：关键词主路一行不动（判据司法层精神保留），本层只兜"官道到不了"的模糊指代。
// ══════════════════════════════════════════════════════════════════════════════════════════

const SEMANTIC_MIN_SCORE = 0.40;    // 绝对下限（双低垃圾防）
const SEMANTIC_MIN_MARGIN = 0.05;   // ★承重判据：top1−top2 相对 margin（实测校准值）
const _semNameLib = new Map();      // gameId → { entries:[{kind,name,refId,vector}] , warming:bool }
const _qvecCache = new Map();       // text → { at, vec }（同一句同轮两面消费零重复 embedding·TTL 60s）

/** 暖库（后台异步·fire-and-forget）：场景名+势力名+丘短称（→正名桥）逐个 embed */
async function _warmSemanticLib(gameId, userId) {
  const st = _semNameLib.get(gameId);
  if (st && (st.entries || st.warming)) return;
  _semNameLib.set(gameId, { warming: true });
  try {
    const models = require('../models');
    const EmbeddingUtil = require('../utils/embedding');
    const [scenes, factions] = await Promise.all([
      models.Scene && models.Scene.find ? models.Scene.find({ gameId }).select('sceneId sceneName').lean() : Promise.resolve([]),
      models.Faction && models.Faction.find ? models.Faction.find({ gameId }).select('name').lean() : Promise.resolve([])
    ]);
    const entries = [];
    for (const s of (Array.isArray(scenes) ? scenes : [])) {
      const name = String(s.sceneName || '').trim();
      if (!name) continue;
      const v = await EmbeddingUtil.getEmbedding(name, null, userId).catch(() => null);
      if (v) entries.push({ kind: 'scene', name, refId: String(s.sceneId || ''), vector: v });
    }
    // 丘短称桥：指向丘场景（★数据派生·不写死——deriveRegionAliases 从场景行派生）
    const aliasMap = deriveRegionAliases(scenes);
    const byName = new Map(entries.filter(e => e.kind === 'scene').map(e => [e.name, e]));
    for (const [alias, canon] of aliasMap) {
      const target = byName.get(canon);
      if (!target) continue;
      const v = await EmbeddingUtil.getEmbedding(alias, null, userId).catch(() => null);
      if (v) entries.push({ kind: 'scene', name: alias, refId: target.refId, vector: v, aliasOf: canon });
    }
    for (const f of (Array.isArray(factions) ? factions : [])) {
      const name = String(f.name || '').trim();
      if (!name) continue;
      const v = await EmbeddingUtil.getEmbedding(name, null, userId).catch(() => null);
      if (v) entries.push({ kind: 'faction', name, refId: String(f._id || ''), vector: v });
    }
    _semNameLib.set(gameId, { entries });
  } catch (e) {
    _semNameLib.delete(gameId);   // 暖失败 ⇒ 下次重试（不卡死在 warming）
  }
}

/** 问句向量（60s 缓存——同一句在同轮被地点/势力两面各问一次） */
async function _queryVec(text, userId) {
  const k = String(text);
  const c = _qvecCache.get(k);
  if (c && (Date.now() - c.at) < 60000) return c.vec;
  const EmbeddingUtil = require('../utils/embedding');
  const vec = await EmbeddingUtil.getEmbedding(k, null, userId).catch(() => null);
  if (vec) _qvecCache.set(k, { at: Date.now(), vec });
  return vec;
}

/**
 * ★向量语义兜底（**只在关键词命中空时由消费方调用**——判据主路不动）。
 * @param {String} text - 玩家输入
 * @param {Object} p - { gameId, userId }
 * @returns {Promise<{scene:Object|null, faction:Object|null, status:String}>}
 *   status ∈ 命中 | 未达阈 | 未暖 | 无向量 | 缺参；scene/faction 命中形 = { name, refId, score, margin, aliasOf? }
 */
async function scanAndResolveSemantic(text, { gameId, userId } = {}) {
  const none = (status) => ({ scene: null, faction: null, status });
  if (!gameId || !text) return none('缺参');
  const lib = _semNameLib.get(gameId);
  if (!lib || !lib.entries) {
    _warmSemanticLib(gameId, userId);   // 后台暖（不 await·本次零命中——合法终态）
    try {
      const { probe } = require('../utils/probeLogger');
      probe('按需-向量兜底', `状态=未暖 问句=${String(text).slice(0, 12)} 档=${gameId}`);
    } catch (_) { /* 埋点静默 */ }
    return none('未暖');
  }
  const qv = await _queryVec(text, userId);
  if (!qv) {
    try {
      const { probe } = require('../utils/probeLogger');
      probe('按需-向量兜底', `状态=无向量 问句=${String(text).slice(0, 12)} 档=${gameId}`);   // 无 key/链路病（诚实缺省）
    } catch (_) { /* 静默 */ }
    return none('无向量');
  }
  const EmbeddingUtil = require('../utils/embedding');
  const bestOf = (kind) => {
    const scored = lib.entries.filter(e => e.kind === kind)
      .map(e => ({ e, s: EmbeddingUtil.cosineSimilarity(qv, e.vector) }))
      .sort((a, b) => b.s - a.s);
    if (!scored.length) return null;
    const top1 = scored[0];
    const margin = scored.length > 1 ? top1.s - scored[1].s : top1.s;
    // ★双条件判据：绝对下限 ∧ 相对 margin（承重=margin·校准见头注）
    if (top1.s < SEMANTIC_MIN_SCORE || margin < SEMANTIC_MIN_MARGIN) return null;
    return { name: top1.e.name, refId: top1.e.refId, score: top1.s, margin, aliasOf: top1.e.aliasOf || undefined };
  };
  const scene = bestOf('scene');
  const faction = bestOf('faction');
  try {
    const { probe } = require('../utils/probeLogger');
    // ★恒打含 0（未达阈也打——"兜底没兜住"和"兜底没在跑"必须分得开·91 §九.3 同族）
    probe('按需-向量兜底', `状态=${scene || faction ? '命中' : '未达阈'} 问句=${String(text).slice(0, 12)} 场景=${scene ? `${scene.name}(${scene.score.toFixed(3)}/m${scene.margin.toFixed(3)})` : '-'} 势力=${faction ? `${faction.name}(${faction.score.toFixed(3)}/m${faction.margin.toFixed(3)})` : '-'} 档=${gameId}`);
  } catch (_) { /* 静默 */ }
  return { scene, faction, status: (scene || faction) ? '命中' : '未达阈' };
}

/** 测试清口（语义库/问句缓存·同 _clearCache 纪律） */
function _clearSemanticCache() { _semNameLib.clear(); _qvecCache.clear(); }

// ══════════════════════════════════════════════════════════════════════════════════════════
// ★天下问法词表·游戏级覆盖单入口（2026-10-18 雷红线「不写死」）：
//   读序 = `Game.config.worldQuestionKeys`（作者配·数组非空才生效）→ 默认 `WORLD_QUESTION_KEYS`。
//   带 TTL 缓存（与名单同纪律）；读不到 Game ⇒ 默认（降级不阻塞）。
// ══════════════════════════════════════════════════════════════════════════════════════════
const _wqkCache = new Map();   // gameId → { at, keys }
async function getWorldQuestionKeys(gameId) {
  if (!gameId) return [...WORLD_QUESTION_KEYS];
  const key = String(gameId);
  const cached = _wqkCache.get(key);
  if (cached && (Date.now() - cached.at) < NAMES_CACHE_TTL_MS) return cached.keys;
  let keys = [...WORLD_QUESTION_KEYS];
  try {
    const models = require('../models');
    if (models.Game && typeof models.Game.findOne === 'function') {
      const g = await models.Game.findOne({ gameId: key }).select('config').lean();
      const custom = g?.config?.worldQuestionKeys;
      if (Array.isArray(custom) && custom.length) {
        const cleaned = [...new Set(custom.map((w) => String(w || '').trim()).filter(Boolean))];
        if (cleaned.length) keys = cleaned;
      }
    }
  } catch (_) { /* 读不到 ⇒ 默认（降级不阻塞） */ }
  _wqkCache.set(key, { at: Date.now(), keys });
  return keys;
}

module.exports = {
  scanPlaceNames,
  scanAndResolve,
  scanAndResolveFactions,   // ★TD-20261017-WORLDFACTS：势力名新入口（地名链不动）
  loadSceneNames,
  loadFactionNames,
  WORLD_QUESTION_KEYS,      // ★天下类问法默认词表（★勿直读——取词走 getWorldQuestionKeys(gameId)·游戏级可覆盖）
  getWorldQuestionKeys,     // ★词表取口（单入口·2026-10-18 雷红线不写死）
  deriveRegionAliases,      // ★丘名短称派生（数据驱动·雷红线：地图场景不是只适配一个游戏）
  scanAndResolveSemantic,   // ★向量语义兜底（2026-10-18 雷定音「向量作补充」·margin 判据）
  SEMANTIC_MIN_SCORE,
  SEMANTIC_MIN_MARGIN,
  _warmSemanticLib,         // ★测试钩子（暖库内部态·生产路径不经此）
  _clearSemanticCache,
  _clearCache,
  DEFAULT_MIN_LEN,
  DEFAULT_MAX_HITS
};
