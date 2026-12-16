/**
 * @file backend/models/action.js
 * @description 行动实体（跨辰 · 一等实体）—— TD-20261106-ACTION-DOMAIN-P0 行动域影子期（雷 2026-11-06 定音）
 *
 * 哲学锚（会典 113 §二 草案）：会典 88 的「行」落成了两件**状态**（日程之卦 / 位移）——
 *   状态能回答「她这一辰在哪」，回答不了「她**正在做成一件什么事**」。本集合是「行动」这个**域**的载体：
 *   一条 action = 一件跨辰的事（谁 · 去找谁/去哪 · 计划辰 · 到达辰 · 状态 · 回执），
 *   时隙只是实体内的刻度，不是独立记录（定音①：粒度=行动实体）。
 *
 * 边界（boundary 暗卫）：
 *   · **唯一写口** = `services/actionDomainService.js` 的 `ActionWriter.createAction`
 *     （本批影子期**生产链零调用**；令 §一 P0-3）。
 *   · ★本批**不写** `changes.location` / 位移（`runtimeState.characterStates`）/ 人锚（`presenceScene`）
 *     —— 令 §二 明写，零行为变更。
 *   · 集合 `actions` 是**运行时集合、无模板权威** ⇒ `schemas/registry-action.json` 在**在册**
 *     （字段级 authority）但**不进** `COLLECTION_TO_ENTITY`（理由见 registry `_meta.purpose`）；
 *     备份按 `backupService` 遍历 `mongoose.models` 自动纳管（`models/worldLog.js:11` 先例，零额外登记）。
 *
 * 最小契约（令 §二 P0 字段）：
 *   actionId（`act_` 前缀）· saveId · ownerId · kind · target{type,id,name?} ·
 *   basis{beadId?,scheduleId?} · plannedChen · arriveChen · status · receipt{code?,text?} ·
 *   visibility · metadata（Mixed 扩展位，**不预设键**）；createdAt/updatedAt = 框架 timestamps。
 *
 * 索引（令 §一 P0-1）：
 *   · `{saveId, ownerId, status}` —— 只读查询口（listActive / listByStatus）的取数面；
 *   · `{saveId, basis.beadId, basis.scheduleId, target.type, target.id}` **唯一** —— 幂等键
 *     （令 §一 写作 `{basis, targetId}`；§二 字段表**无** `targetId` 字段，P0-3 明写幂等键
 *     = `basis+target.type+target.id` ⇒ 按**真实路径**建唯一索引，★不新增任何字段）。
 *     ★★Q2 定音（雷 2026-11-06）：幂等键**必须含 `saveId`**（行动是档内实体）——
 *     否则两档同 `basis+target` 会撞同一条唯一索引、第二档被静默吸收（P3 反核实测）。
 *
 * @module models/action
 * @author 大荒九丘
 * @version 1.0.0
 */

const mongoose = require('mongoose');

// ══════════════════════════════════════════════════════════════════════
// 一 子结构（★全部 `_id:false`：行动是叶子实体，子结构不是独立文档）
// ══════════════════════════════════════════════════════════════════════

/** 目标：人优先、场景兜底（定音②）；`name` 只作可读冗余，**判定一律用 `id`** */
const targetSchema = new mongoose.Schema({
  type: { type: String, required: true, enum: ['character', 'scene'] },
  id: { type: String, required: true },
  name: { type: String, default: '' }
}, { _id: false });

/** 依据：决断珠 entryId / 玩家邀约珠 id（幂等键的**前两半**） */
const basisSchema = new mongoose.Schema({
  beadId: { type: String, default: null },
  scheduleId: { type: String, default: null }
}, { _id: false });

/** 回执：结果/失败原因/叙事一句（会典 113 §2.1：「失败/取消是合法结局·必须留痕」） */
const receiptSchema = new mongoose.Schema({
  code: { type: String, default: '' },
  text: { type: String, default: '' }
}, { _id: false });

// ══════════════════════════════════════════════════════════════════════
// 二 主 schema
// ══════════════════════════════════════════════════════════════════════

const actionSchema = new mongoose.Schema({
  // === 唯一标识 ===
  actionId: {
    type: String,
    required: true,
    unique: true,
    index: true
  },

  // === 归属 ===
  saveId: {
    type: String,
    required: true,
    index: true
  },
  ownerId: {
    type: String,
    required: true,
    index: true
  },

  // === 行动语义（会典 113 §2.2 词表） ===
  kind: {
    type: String,
    required: true,
    enum: ['seek', 'goto', 'errand', 'avoid', 'return', 'accompany']
  },
  target: { type: targetSchema, required: true },
  basis: { type: basisSchema, default: () => ({ beadId: null, scheduleId: null }) },

  // === 时间刻度（辰序数：与 `characterPositionAuthority.chenIndex` 同一来源，不另立时钟） ===
  plannedChen: { type: Number, default: null },   // 计划辰（何时动身）
  arriveChen: { type: Number, default: null },    // 到达辰（到达门·写口按 plannedChen 推）

  // === 生命周期（会典 113 §2.3 状态机） ===
  // ★★P5（TD-20261106-ACTION-DOMAIN-P5 C-1·雷 2026-11-06 定音 C-0 甲案）：**加 `closed`**
  //   ——「来，也要会去」的收尾态：`present → returning → closed`。closed 是**终态**（不再复活），
  //   ★读口覆盖集仍是 `{arrived, present}` ⇒ closed **不再覆盖位置**（她已回日程）。
  status: {
    type: String,
    required: true,
    enum: ['pending', 'enroute', 'arrived', 'present', 'returning', 'failed', 'cancelled', 'closed'],
    default: 'pending',
    index: true
  },

  // === 回执与可见性 ===
  receipt: { type: receiptSchema, default: () => ({ code: '', text: '' }) },
  // 玩家可见性：on_arrival=到了才可见 / always=全程可见（会典 113 §2.1）
  visibility: { type: String, default: 'on_arrival' },

  // === 扩展位（Mixed·不预设键；P2 起放行程段/到达事件等，未定音前不占字段） ===
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} }
}, { timestamps: true });

// ══════════════════════════════════════════════════════════════════════
// 三 索引（令 §一 P0-1 两条）
// ══════════════════════════════════════════════════════════════════════

// 只读查询面：按档 + 角色 + 状态取进行中行动
actionSchema.index({ saveId: 1, ownerId: 1, status: 1 });

// ★幂等键（唯一）：同 **档内** `basis + target` ⇒ 只允许一条行动（P0-3；★Q2 定音 2026-11-06：**必须含 `saveId`**）。
//   ★为什么不写成单一 `targetId` 字段的索引：令 §二 字段表**没有** `targetId`（只有 `target.id`），
//     且 P0-3 把幂等键逐字定为 `basis+target.type+target.id` ⇒ 直接对**真实路径**建唯一索引，
//     既不新增字段，也不让"唯一"约束与实际幂等键错位。
//   ★★Q2（P3 反核实测）：原索引**缺 `saveId`** ⇒ 唯一约束是**全局**的：两个存档出现相同
//     `basis`（存档复制 / 同一决断珠回放 / 夹具）时，第二档的写会被第一档静默吸收
//     （`created=false`、返回别人档那条）。行动是**档内实体** ⇒ 唯一键必须带 `saveId`。
actionSchema.index(
  { saveId: 1, 'basis.beadId': 1, 'basis.scheduleId': 1, 'target.type': 1, 'target.id': 1 },
  { unique: true }
);

module.exports = mongoose.model('Action', actionSchema);
