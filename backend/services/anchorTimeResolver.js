/**
 * ★★A-1（TD-20261016-OPENING-ARCH 施工令 §7.1）—— **历法锚取法收口**
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * ★病灶（离昭 2026-10-16 诊断 · 本件复核逐字一致）
 * ═══════════════════════════════════════════════════════════════════════════
 * 原写法（`routes/scenes.js:160` / `:541` / `:611` · `sceneTopologyService.js:311`）：
 *     `const cal = await CalendarConfig.findOne({ gameId });`      ← ★无 sort、无口径
 * 而**库内同 gameId 有两份日历**（实测原始文档）：
 *     · `cal_1777507689911_3988`（「大荒历」· startTime.year=1270000）⇒ ★**库内无 `anchorTime`**
 *     · `cal_1778287795336_7728`（「大荒轩辕历」· startTime.year=15）  ⇒ ★**真锚 `{origin:1,epoch:2,cycle:3,era:12}`**
 * `findOne` 命中**前者**；而 `models/calendarConfig.js:66-69` 四键各 **`default: 1`**
 * ⇒ ★**mongoose 把"库内没有"填成"全 1"** ⇒ ★deriver 收到的**永远是等于空锚的常量锚**
 * ⇒ ★**上卦 88/88 恒「乾」**（实测：`findOne` 全 1 锚与空锚 `{}` 产出**逐档相同**）。
 *
 * ★★这与 `$exists` 病**同族**：**键在 · 值是假的**（键在 ≠ 有值）。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * ★本件的口径（★单一读路径）
 * ═══════════════════════════════════════════════════════════════════════════
 *   ① **判据前移到原始文档层**：`{'anchorTime.origin': { $exists: true }}`
 *      —— ★**在库内**判"这份日历究竟有没有锚"（而不是让 mongoose 的 `default` 代答）
 *   ② 多份都带锚 ⇒ 取 `_id` 最大者（**确定性**·不随驱动器返回顺序漂）
 *   ③ **一份都没有** ⇒ ★**显式回落空锚 `{}`** + ★**响亮告警**（照 `routes/scenes.js:155` 体例）
 *      —— ★**绝不允许 `default:1` 继续把"缺失"伪装成"有效"**
 *
 * ★★为什么**不**选施工令里的现成两案（★施工相选并写明，见回执）：
 *   · **(甲) `findOne({gameId}).sort({_id:1})`** —— ★**实测不治病**：升序 `_id` 取到的正是
 *     **无锚的「大荒历」**（`cal_1777507689911` < `cal_1778287795336`）⇒ ★只是把"取错"
 *     变成"确定地取错"。（倒序 `-1` 能取对，但那是**巧合**：靠 `_id` 里嵌的时间戳。）
 *   · **(乙) 从 `Game.config` 取锚** —— ★**当前不可实施**：实测 `games.config` **无任何锚字段**
 *     （`{allowCustomCharacter, enableWorldbook, openingMessage, themeColor, aiModel, bgm}`）
 *     ⇒ 走乙须**先给书级锚安家并写库**（★违反本批"零库写"）⇒ 已登记为**后续重构方向**（见回执"未证实"）。
 *   ⇒ 故本件取 **甲′ = 甲 的"确定性化"之意 + 直击真根因的 `$exists` 判据**（★非第三种改法·是甲的加强）。
 *
 * ★影响半径：★★**只影响"今后新建场景"与"实时推导兜底支"** ⇒ ★**存量 88 档一字不改**
 *   （实时推导支现被 `sceneTopologyService.js:301` 的 `hexagram.name` 短路口挡住 ⇒ **今日不可达**）
 * ★本模块**零写库**（只有 `findOne`）。
 */

'use strict';

const Logger = require('../utils/logger');

/** 锚的原始文档判据（★在库内判"有没有"·与 mongoose `default:1` 拉开） */
const ANCHOR_EXISTS_QUERY = { 'anchorTime.origin': { $exists: true } };

/**
 * 解析某游戏的**世界原点锚**（`{origin, epoch, cycle, era}`）
 *
 * @param {string} gameId
 * @param {{tag?: string, model?: object}} [options] `tag` 只用于告警文案定位调用口；`model` 供测试注入
 * @returns {Promise<{anchorTime: object, source: string, calendarId: (string|null)}>}
 *   `source` ∈ `'calendar:with-anchor'`（库内确有锚）· `'fallback-empty'`（★显式回落·已响亮告警）
 */
async function resolveAnchorTime(gameId, options = {}) {
  const tag = options.tag || '未知口';
  const CalendarConfig = options.model || require('../models').CalendarConfig;

  // ★防御式链式调用（判例：调用方/测试可能给"无 `.sort` 的 thenable"桩）
  const q = CalendarConfig.findOne(Object.assign({ gameId }, ANCHOR_EXISTS_QUERY));
  const cal = (q && typeof q.sort === 'function') ? await q.sort({ _id: -1 }) : await q;

  if (cal && cal.anchorTime) {
    return {
      anchorTime: cal.anchorTime,
      source: 'calendar:with-anchor',
      calendarId: cal._id ? String(cal._id) : null
    };
  }

  // ★★显式回落 + 响亮告警 —— ★不许静默使用 `default:1`（那是"等于空锚的常量锚"）
  Logger.warn(
    `[Anchor] ★历法锚缺失（gameId=${gameId} · 口=${tag}）⇒ ★显式回落空锚 {}；` +
    '上卦将按空锚推导（depth 无关·恒「乾」）—— ★请核该游戏的 CalendarConfig 是否真的写了 anchorTime；' +
    '★不要把 models/calendarConfig.js:66-69 的 default:1 当作有效锚（那是"键在·值是假的"同族病）'
  );
  return { anchorTime: {}, source: 'fallback-empty', calendarId: null };
}

module.exports = { resolveAnchorTime, ANCHOR_EXISTS_QUERY };
