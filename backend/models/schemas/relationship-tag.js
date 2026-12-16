const mongoose = require('mongoose');

// ═══════════════════════════════════════════
// 关系标签 `relationshipTags` 共享基座（N-2 · TD-20260918-BATCHN）
//   两壳（`Character.relationshipTags` NPC 壳 / `UserCharacter.relationshipTags` 玩家壳）
//   的子结构**逐字全同**（子键含 `_id` 亦同·P1 普查 §6.1 第 10 行）
//   ⇒ 定义**只允许有一处**（判例㉑）。
//
//   ★形态 = **实例同源**（N-v2 定音一 · 形态①）：两壳今日都是**内联数组子文档**，
//     与具名 schema 的 DocumentArray **同构**（`path.instance` 同为 `Array`、
//     子文档同为带 `_id` 的 Embedded）⇒ 本项**拓扑中性**，可安全换引用。
//
//   ★★**禁止 `_id: false`**：真库既有 tag 子文档**带 `_id`**（两壳今日均未禁用它）
//     ⇒ 加上即改变落库形状与去重语义。
//   ★**不加 `default: undefined` / 任何 default**：mongoose 数组本身隐式 `[]`
//     ＝今日行为；显式 default 会把"缺键"变成"恒 `[]`"（行为变更）。
//   ★`required: true` 三键**保留**（两壳今日皆有）；`yaobianBeadId` 保留 `default: ''`。
//
//   ★★**本文件导出的实例只读**（P3 反核 P-7）：`RelationshipTagSchema` 被两壳**共实例**引用
//     ⇒ 对它 `add()` / 改 `options` 会**同时**作用于两壳的 `caster.schema`
//     （实测：NPC 侧 `caster.schema.add({…})` ⇒ UC 侧 caster 亦出现该字段；
//      但两壳**父 schema 的 `paths` 已在编译期固化** ⇒ 不回溯污染父表）。
//     ⇒ 一律**不得**对本导出做写操作（要扩展请改本文件，并走一次 N-a 锚）。
//   ★同族风险面：`schemas/bazi.js` 导出的 `BaziPillarSchema`/`MingGongSchema`/`DaXianStepSchema`
//     自 N-4a 起亦为**两壳共实例**（改前 UC 各自内联、天然隔离）⇒ 同一条"只读"纪律适用。
// ═══════════════════════════════════════════

/**
 * 关系标签子 schema（两壳同源）。
 *
 * 语义（照 `UserCharacter.relationshipTags` 既有注释）：
 *   `tag` = 关系称谓（如「师妹」「师尊」·呈现用名）；
 *   `targetCharId` = 目标角色 `_id`（**存储用 id**·指向 `Character` 集合）；
 *   `detail` = 关系细节（必填·告诉 AI「她们之间到底什么关系」·一人多身份多条目）；
 *   `yaobianBeadId` = 标签 → 爻变珠展开态。
 */
const RelationshipTagSchema = new mongoose.Schema({
  tag: { type: String, required: true },
  targetCharId: { type: String, required: true },
  detail: { type: String, required: true },
  yaobianBeadId: { type: String, default: '' }
});

module.exports = {
  RelationshipTagSchema
};
