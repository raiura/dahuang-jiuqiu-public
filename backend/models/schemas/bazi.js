const mongoose = require('mongoose');
// N-4b（TD-20260918-BATCHN·2026-09-18）：`birthTime`/`qiYun`/`daXianConfig` 字段定义与
// `models/userCharacter.js` 的 nested `mingPan` **共引**同一工厂（判例㉑单一出口·各自展开成新对象）
const { birthTimeFields, qiYunFields, daXianConfigFields } = require('./ming-pan-fields');

// ═══════════════════════════════════════════
// 先天八字命盘子 Schema（Agent-H v1.0）
//   ★N-4a（TD-20260918-BATCHN·2026-09-18）：本文件导出的
//     `BaziPillarSchema` / `MingGongSchema` / `DaXianStepSchema` 现为
//     **NPC 壳（`character.js`）与玩家壳（`userCharacter.js`）共实例**
//     —— 改前玩家壳自己内联了逐字相同的三份（天然隔离），本批改为同源引用。
//   ★★**这些实例只读**（P3 反核 P-7）：`add()` / 改 `options` 会同时作用于两壳的 caster
//     （父 schema 的 `paths` 编译期已固化 ⇒ 不回溯；风险面 = options / 后续 add）。
//     要扩展请改本文件，并走一次 N-a 锚（`tests/batchn-l3-shared-subschema.test.js`）。
// ═══════════════════════════════════════════

const BaziPillarSchema = new mongoose.Schema({
  gan: { type: String, default: '' },
  zhi: { type: String, default: '' },
  element: { type: String, default: '' },
  nayin: { type: String, default: '' }
}, { _id: false });

const BaziSchema = new mongoose.Schema({
  year: { type: BaziPillarSchema, default: () => ({}) },
  month: { type: BaziPillarSchema, default: () => ({}) },
  day: { type: BaziPillarSchema, default: () => ({}) },
  hour: { type: BaziPillarSchema, default: () => ({}) }
}, { _id: false });

const MingGongSchema = new mongoose.Schema({
  gan: { type: String, default: '' },
  zhi: { type: String, default: '' },
  hexagram: { type: String, default: '' },
  position: { type: String, default: '' },
  description: { type: String, default: '' }
}, { _id: false });

const DaXianStepSchema = new mongoose.Schema({
  step: { type: Number, default: 0 },
  startAge: { type: Number, default: 0 },
  endAge: { type: Number, default: 0 },
  gan: { type: String, default: '' },
  zhi: { type: String, default: '' },
  hexagram: { type: String, default: '' },
  element: { type: String, default: '' },
  nayin: { type: String, default: '' },
  description: { type: String, default: '' }
}, { _id: false });

const QiYunSchema = new mongoose.Schema(qiYunFields(), { _id: false });

const MingPanSchema = new mongoose.Schema({
  birthTime: { ...birthTimeFields() },
  bazi: { type: BaziSchema, default: () => ({}) },
  mingGong: { type: MingGongSchema, default: () => ({}) },
  shenGong: { type: MingGongSchema, default: () => ({}) },
  daXian: { type: [DaXianStepSchema], default: [] },
  qiYun: { type: QiYunSchema, default: () => ({}) },
  daXianConfig: { ...daXianConfigFields() }
}, { _id: false });

module.exports = {
  BaziPillarSchema,
  BaziSchema,
  MingGongSchema,
  DaXianStepSchema,
  QiYunSchema,
  MingPanSchema
};
