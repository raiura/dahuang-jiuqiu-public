/**
 * prologueConfigService —— **开场架构唯一入口**（TD-20261016-OPENING-ARCH · 丙案）
 *
 * ── 立意（负责人 2026-10-16 逐字·本令与旧读的根本差别）──────────────────────────────────
 *   「**丙的意思就是把开场的特例代码形成专用的开场架构，类似我们选择出生地的思路。
 *     之前之所以做成银蕊作为导入的展示，纯粹是为了录屏方便，快速的做的原型。**」
 *   ⇒ ★**开场 = 配置里的一个阶段 + 一套渲染**（`config.opening.sequence[]`），
 *     ★序章只是它的**第 1 个实例**；★`companionRef`（银蕊）**降为可选展示项**。
 *
 * ── 为什么要有它（读侧权威）──────────────────────────────────────────────────────────
 *   序章/开场文本**随世界包分发**：`Game.config` 是**声明式扁平 nested path（strict）** ⇒ 未声明的
 *   `config.opening` 在真库**永不存在**；`initDefaultGames` 对已存在 slug 见即跳过 ⇒ 模板改动不会进真库。
 *   故「真库缺 ⇒ 回落 `backend/data/default-games.json` 模板」是**唯一权威**的读法。
 *   ★本文件把该回落收敛为**一处**（判例㉑）——route（`routes/games.js`）与装配链
 *     （`dialogueContextBuilder` / `establishedFactsService`）**同源调用**。
 *
 *   ★**旧内联实现（沿革留痕·判例 ④-22）**：原在 `routes/games.js:1113-1124` 内联，
 *     后收敛到 `PrologueConfig.getPrologueConfig`（调用点 `:1120-1126`）。
 *
 * ── 读取优先级（`getOpeningConfig`·本令新增）────────────────────────────────────────
 *   ① 真库 `game.config.opening.sequence`（非空）⇒ 原样返回
 *   ② 缺 ⇒ 模板按 **slug 精确匹配** 的 `config.opening.sequence`
 *   ③ 仍缺 ⇒ ★**【合成】由旧 `config.prologue` 合成 1 条 instance**（screens/sceneId/companionRef/
 *      entryName **逐字映射**）⇒ ★**老档/老配置/老模板零行为变化**
 *   ④ 全缺 ⇒ `null`（调用方据此**响亮留痕**，不静默注入半套配置）
 *
 * ── 兼容面（★本批**只加不删**·判例㉑ 外部调用面）──────────────────────────────────────
 *   · `getPrologueConfig(game, slug)` —— 旧函数**原样保留**（`routes/games.js` 仍用它把
 *     `payload.config.prologue` 注入 `GET /api/games/:slug` ⇒ ★前端"双读窗口"）
 *   · `getRecapSpec(game, slug)` —— 旧函数**原样保留**（薄包装：三字段齐才返；老测试与老调用面）
 *
 * ── 行为契约（抽出前**逐字一致**）────────────────────────────────────────────────────
 *   · 真库有配置 ⇒ **原样返回**（不合并模板；模板不是"补丁源"）
 *   · 真库缺 ⇒ 按 **slug 精确匹配**模板；匹配不到 ⇒ `null`（**不猜、不模糊匹配**）
 *   · 任何异常 ⇒ `null` + `Logger.warn`（读侧回落失败**不影响**游戏本体/装配主链）
 *
 * ── 旧字段（甲案用·其余字段原样）────────────────────────────────────────────────────
 *   · `sceneId`         —— 序章发生地（野味轩）⇒ 存档态注入的**场景门槛**
 *   · `recapEntryName`  —— 【开场既定事实】的**内容源**（那条世界书条目的 `name`）⇒ 文案不重写（判例㉑）
 *   · `recapCompanion`  —— 序章登场角色名（银蕊）⇒ ★丙案起 = **合成到 `companionRef`（仅展示）**
 *
 * @module services/prologueConfigService
 */

'use strict';

const Logger = require('../utils/logger');

/** ★默认实例 id（= `data.intro` 的键名来源；旧 `config.prologue` 合成时用它） */
const DEFAULT_OPENING_INSTANCE_ID = 'prologue';
/** ★默认段名（★红线：`【序章既定事实】` 逐字不变） */
const DEFAULT_SECTION_TITLE = '序章既定事实';

/**
 * 取某书的序章配置（真库优先 · 模板回落）—— ★**旧函数·原样保留**（外部调用面）
 * @param {Object|null} game - Game 文档（mongoose doc 或 plain object）
 * @param {Object|null} [game.config] - 其 config（含 prologue 时优先）
 * @param {String} slug - 书的 slug（**精确匹配**模板用）
 * @returns {Object|null} 序章配置，或 null
 */
function getPrologueConfig(game, slug) {
  try {
    const live = game && game.config && game.config.prologue;
    if (live) return live;
    if (!slug) return null;
    const defaults = require('../data/default-games.json');
    const tpl = (defaults.games || [])
      .find((g) => g.game && g.game.slug === slug);
    return (tpl && tpl.game && tpl.game.config && tpl.game.config.prologue) || null;
  } catch (e) {
    Logger.warn('[Prologue] 序章模板回落读取失败（不影响主链）:', e.message);
    return null;
  }
}

/**
 * 取"序章既定事实"的注入门槛与内容源（甲案）—— ★**旧函数·原样保留**
 * @param {Object|null} game
 * @param {String} slug
 * @returns {{ sceneId: string, recapEntryName: string, recapCompanion: string }|null}
 *          ★三字段任一缺失 ⇒ 返回 null（调用方据此**响亮留痕**，不静默注入半套配置）
 */
function getRecapSpec(game, slug) {
  const p = getPrologueConfig(game, slug);
  if (!p) return null;
  const sceneId = String(p.sceneId || '').trim();
  const recapEntryName = String(p.recapEntryName || '').trim();
  const recapCompanion = String(p.recapCompanion || '').trim();
  if (!sceneId || !recapEntryName || !recapCompanion) return null;
  return { sceneId, recapEntryName, recapCompanion };
}

/**
 * ★旧 `config.prologue` ⇒ **合成 1 条 opening instance**（**逐字映射**·③ 兼容支）。
 * @param {Object|null} p - 旧 prologue 配置
 * @returns {Object|null} instance（p 非法 ⇒ null）
 */
function _synthInstanceFromPrologue(p) {
  if (!p || typeof p !== 'object') return null;
  return {
    id: DEFAULT_OPENING_INSTANCE_ID,
    enabled: true,
    version: p.version || 1,
    sceneId: String(p.sceneId || '').trim(),
    screens: Array.isArray(p.screens) ? p.screens : [],
    // ★★`companionRef` = 旧 `recapCompanion` 的**展示位**
    //   （★不再作门槛判据 —— 负责人裁定："银蕊纯粹是为了录屏方便的原型"）
    companionRef: String(p.recapCompanion || '').trim(),
    establishedFact: {
      entryName: String(p.recapEntryName || '').trim(),
      sectionTitle: DEFAULT_SECTION_TITLE,
      gate: { seenKey: DEFAULT_OPENING_INSTANCE_ID, sceneIdRef: 'self' }
    }
  };
}

/** ★instance 形态合法性（★只认"能定位/能注入"的最低面：有 id） */
function _isUsableInstance(it) {
  return !!(it && typeof it === 'object' && String(it.id || '').trim());
}

/**
 * ★★取某书的**开场配置**（丙案·唯一入口）：`{ version, sequence[] }`
 *
 * @param {Object|null} game - Game 文档（mongoose doc 或 plain）
 * @param {String} slug - 书的 slug（**精确匹配**模板用）
 * @returns {{version: number, sequence: Array<Object>}|null}
 *          `null` = 真库/模板/旧配置**都没有**（调用方**响亮留痕**·不静默注入半套）
 */
function getOpeningConfig(game, slug) {
  try {
    // ① 真库优先：`config.opening.sequence`（非空）
    const live = game && game.config && game.config.opening;
    if (live && Array.isArray(live.sequence) && live.sequence.filter(_isUsableInstance).length) {
      return { version: live.version || 1, sequence: live.sequence };
    }

    // ② 模板回落（按 slug **精确匹配**·不模糊不猜）
    let tplCfg = null;
    if (slug) {
      const defaults = require('../data/default-games.json');
      const tpl = (defaults.games || []).find((g) => g.game && g.game.slug === slug);
      tplCfg = (tpl && tpl.game && tpl.game.config) || null;
    }
    const tplOpening = tplCfg && tplCfg.opening;
    if (tplOpening && Array.isArray(tplOpening.sequence) && tplOpening.sequence.filter(_isUsableInstance).length) {
      return { version: tplOpening.version || 1, sequence: tplOpening.sequence };
    }

    // ③ 合成：旧 `config.prologue`（真库优先 → 模板）⇒ ★老档/老配置零行为变化
    const liveLegacy = game && game.config && game.config.prologue;
    if (liveLegacy) {
      const it = _synthInstanceFromPrologue(liveLegacy);
      if (it) return { version: (liveLegacy.version || 1), sequence: [it] };
    }
    const tplLegacy = tplCfg && tplCfg.prologue;
    if (tplLegacy) {
      const it = _synthInstanceFromPrologue(tplLegacy);
      if (it) return { version: (tplLegacy.version || 1), sequence: [it] };
    }

    // ④ 全缺
    return null;
  } catch (e) {
    Logger.warn('[Opening] 开场配置读取失败（不影响主链）:', e.message);
    return null;
  }
}

module.exports = {
  // ★丙案唯一入口
  getOpeningConfig,
  // ★旧函数（**薄包装/原样保留**·外部调用面：`routes/games.js` 与老测试）
  getPrologueConfig,
  getRecapSpec,
  // ★常量（调用方/测试挂点）
  DEFAULT_OPENING_INSTANCE_ID,
  DEFAULT_SECTION_TITLE,
  // 测试挂点
  _TEMPLATE_PATH: require('path').join(__dirname, '..', 'data', 'default-games.json'),
  _synthInstanceFromPrologue
};
