const mongoose = require('mongoose');

// ═══════════════════════════════════════════
// 观法协议 `observationProtocol` 共享基座（N-1 · TD-20260918-BATCHN）
//   两壳（`Character.observationProtocol` NPC 壳 / `UserCharacter.observationProtocol` 玩家壳）
//   的声明**逐字全同·零差异**（P1 离昭普查 §6.1 第 6 行）
//   ⇒ 定义**只允许有一处**（判例㉑「一个概念一个出口」）。
//
//   ★为什么是**定义工厂**而不是 `{ type: XxxSchema }`（N-v2 定音一 · 形态②）：
//     两壳此字段今日都是 **nested（嵌套路径）**——`schema.path('observationProtocol')` **未定义**，
//     只有子路径。若整块改引 sub-schema ⇒ nested → Embedded ⇒ `doc.observationProtocol.language = X`
//     这类深键赋值**不再被 `isModified` 观测**（mongoose 8.22.1 实测·令 §6.2①）
//     ⇒ 同族深键语义（如命盘把门）会 fail-open。本批红线＝**零行为变化** ⇒ 走工厂。
//
//   ★为什么工厂必须**每次返回新的字面量对象**：两个壳各调用一次。
//     ★实测（P3 小天道反核复核·令 §八 勘误三）：mongoose 构造 `Schema` 时**确实**会**就地改写**
//       传入的定义对象（实测：`authorOverrides.default` 由 `{}` 被改写成函数）；
//       但"共享同一份对象 ⇒ **后构造的壳拿到被污染的定义**"这一**后果面未能复现**
//       （同一对象连喂两次 `new Schema()`，两次 pathdefs 逐字相同）。
//     ⇒ 取工厂形的理由是**可推理的确定性**（不依赖 mongoose 内部是否拷贝），
//       **不是**"已观测到跨壳污染"。★降级必留痕：此处原断言的后果面已被反核推翻。
//
//   ★`authorOverrides` 的 `default: {}` **必须保留**：它不发明值（空对象＝未设），
//     且是既有行为（`UserCharacter` 的 `_migrateToV3` 里有「observationProtocol 补齐 authorOverrides」同一形状的补齐）。
//   ★`senses` / `symptoms` 是 `[{ type: String }]` **无 default**（mongoose 数组隐式 `[]`）；不得补 default。
// ═══════════════════════════════════════════

/**
 * 观法协议字段定义（**工厂**·每次调用返回新的字面量对象）。
 *
 * ★外层用法（两壳**一致**）：
 *   ```js
 *   observationProtocol: observationProtocolFields(),
 *   ```
 *   ——★**不得**写成 `{ ...observationProtocolFields(), default: () => ({}) }`：
 *     mongoose 8.22.1 **实测拒绝**该形（无 `type` 键 ⇒ 被当作 nested 递归，
 *     `default` 被当成一个名为 `default` 的子路径）：
 *     `Invalid schema configuration: Default is not a valid type at path observationProtocol.default`。
 *   ★行为等价实测（隔离探针·两模型对照）：本工厂形与今日 inline nested 形在 **7 项读数**上
 *     **逐字相同**——`path('observationProtocol')` 未定义 / 子路径 15 条 /
 *     `new M({}).observationProtocol` / `toObject()` / 深键赋值 `isModified('observationProtocol.language')` /
 *     `isModified('observationProtocol')` / 空 `senses` 数组（见令 §6.8 勘误收录的探针输出）
 *     ⇒ 外层 `default` 对本字段**非必要**（nested 子键自带 default 已撑起对象壳）。
 *     （我方上一步按施工令文案加过外层 `default`，模型加载当场抛上面那条错 ⇒ 已回退。）
 *
 * @returns {Object} mongoose 路径定义字面量（新对象）
 */
function observationProtocolFields() {
  return {
    language: {
      sentencePattern: { type: String, default: '' },
      punctuation: { type: String, default: '' },
      metaphor: { type: String, default: '' }
    },
    senses: [{ type: String }],
    timeSense: { type: String, default: '' },
    heatLeak: {
      point: { type: String, default: '' },
      channel: { type: String, default: '' },
      trigger: { type: String, default: '' }
    },
    coldShell: {
      point: { type: String, default: '' },
      channel: { type: String, default: '' },
      trigger: { type: String, default: '' }
    },
    narrativeRhythm: { type: String, default: '' },
    oppositeAlert: {
      name: { type: String, default: '' },
      symptoms: [{ type: String }]
    },
    authorOverrides: { type: mongoose.Schema.Types.Mixed, default: {} }  // V3新增
  };
}

/**
 * 观法协议**值默认**（第三/第四份字面量的唯一出处·N1 增补）。
 *
 * 渊源：原 `Character.ensureV2Structure` 里 `observationProtocol: data.observationProtocol || { … }`
 *   ——那是**值**（普通对象，非 schema 定义），与上方路径定义同形不同物。
 *
 * ★返回**每次全新的深拷贝**：调用方（`Character.createWithDefaults` 之类）会把它挂进
 *   新文档并被后续就地赋值；若返回共享对象，一次改写会污染后续所有调用。
 * ★值**逐字**照旧（含 `senses: []` / `symptoms: []` / `authorOverrides: {}`）；
 *   顺序亦照旧（`language → senses → timeSense → heatLeak → coldShell → narrativeRhythm →
 *   oppositeAlert → authorOverrides`）。
 *
 * @returns {Object} 观法协议空壳值（新对象）
 */
function defaultObservationProtocol() {
  return {
    language: { sentencePattern: '', punctuation: '', metaphor: '' },
    senses: [],
    timeSense: '',
    heatLeak: { point: '', channel: '', trigger: '' },
    coldShell: { point: '', channel: '', trigger: '' },
    narrativeRhythm: '',
    oppositeAlert: { name: '', symptoms: [] },
    authorOverrides: {}
  };
}

module.exports = {
  observationProtocolFields,
  defaultObservationProtocol
};
