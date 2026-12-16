// ═══════════════════════════════════════════
// 标量枚举字段常量（N-3 · TD-20260918-BATCHN）
//   只抽**带 `enum`**的标量（无 enum ＝ 无漂移面，不入基座）：
//     `gender`      两壳**逐字全同**（`enum` + `default:'unknown'`·P1 普查 §6.1 第 2 行）
//     `factionRole` 两壳**逐字全同**（`enum` 同 · **两壳皆无 default**·P1 普查 §6.1 第 8 行）
//
//   ★形态 = **枚举常量**（N-v2 定音一 · 形态③）：全树 `enum` 数组字面量只出现一次。
//   ★为什么是"常量 + 展开"而不是共享同一对象：mongoose 构造 `Schema` 时**确实**会**就地改写**
//     传入的路径定义对象（实测见 `observation-protocol.js` 头注）；但"共享 ⇒ 后构造的壳被污染"
//     这一**后果面未能复现**（P3 反核复核·令 §八 勘误三）⇒ 取展开形的理由是**可推理的确定性**，
//     **不是**已观测到的跨壳污染（★降级必留痕）。
//
//   ★★`FACTION_ROLE_FIELD` **不得有 `default`**：两壳今日皆无 default
//     ⇒ 加任何 default 会把真库 `mem_1783399678271_5357` 的**字段缺失**发明成 `'rogue'`
//     （判例㉒「把没有说成有」·N-c 锚红）。
//   ★`GENDER_FIELD.default === 'unknown'` **必须保留**（两壳既有行为·NPC/UC 空构造同读数）。
//
//   ★**本批不入基座**（同名不同物 / 无漂移面·N-v2 定音三）：`factionTitle`（无 enum）、
//     `name`（UC 多 `trim`+`maxlength:50`）、`color`（default 不同）、`_schemaVersion`
//     （UC `default:3 enum:[1,2,3]` / NPC `default:null`）、`core`、`congenital`。
// ═══════════════════════════════════════════

/**
 * 性别三态（两壳同源）。
 * 用法：`gender: { ...GENDER_FIELD },`
 */
const GENDER_FIELD = {
  type: String,
  enum: ['male', 'female', 'unknown'],
  default: 'unknown'
};

/**
 * 势力身份三态（两壳同源·**无 default**——未入势力/未迁移保持 `undefined`，
 * enum 校验跳过 `undefined`；读取层按 legacy 回退解释）。
 * 用法：`factionRole: { ...FACTION_ROLE_FIELD },`
 */
const FACTION_ROLE_FIELD = {
  type: String,
  enum: ['rogue', 'member', 'leader']
};

module.exports = {
  GENDER_FIELD,
  FACTION_ROLE_FIELD
};
