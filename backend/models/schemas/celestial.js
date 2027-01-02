const mongoose = require('mongoose');
const { CANONICAL_STAR_MAP } = require('../../../public/js/shared/star-canonical-v1');

// D1-1：Schema 默认坎与所有运行时默认出口共用同一份七字段正典。
const DEFAULT_KAN_STAR = CANONICAL_STAR_MAP['坎'];

// ═══════════════════════════════════════════
// 命星系统子 Schema（Agent-F v1.0）
// ═══════════════════════════════════════════

const StarSchema = new mongoose.Schema({
  name: { type: String, default: DEFAULT_KAN_STAR.name, enum: [
    '北斗第一星·天枢', '北斗第二星·天璇', '北斗第三星·天玑',
    '北斗第四星·天权', '北斗第五星·玉衡', '北斗第六星·开阳', '北斗第七星·摇光'
  ]},
  alias: { type: String, default: DEFAULT_KAN_STAR.alias, enum: ['贪狼', '巨门', '禄存', '文曲', '廉贞', '武曲', '破军'] },
  hexagram: { type: String, default: DEFAULT_KAN_STAR.hexagram, enum: ['乾', '坤', '震', '巽', '坎', '离', '艮', '兑'] },
  element: { type: String, default: DEFAULT_KAN_STAR.element, enum: ['金', '木', '水', '火', '土'] },
  nature: { type: String, default: DEFAULT_KAN_STAR.nature, enum: ['健', '顺', '动', '入', '陷', '丽', '止', '悦', '变化'] },
  position: { type: String, default: DEFAULT_KAN_STAR.position, enum: ['东方', '南方', '西方', '北方', '中央', '东北', '西南', '东南', '西北'] },
  brightness: { type: String, default: DEFAULT_KAN_STAR.brightness, enum: ['恒亮', '变星', '隐现'] }
}, { _id: false });

const BondSchema = new mongoose.Schema({
  acquiredAt: { type: String, default: '出生时刻', enum: ['出生时刻', '觉醒之时', '遇劫之际', '拜师之日', '契约之刻', '未知'] },
  manifestation: { type: String, default: '足跟刺痛时星隐现', maxlength: 200 },
  strength: { type: Number, default: 0.5, min: 0, max: 1 }
}, { _id: false });

const ResonanceDimensionSchema = new mongoose.Schema({
  boost: { type: [String], default: [] },
  suppress: { type: [String], default: [] },
  description: { type: String, default: '', maxlength: 300 }
}, { _id: false });

const ResonanceSchema = new mongoose.Schema({
  year: { type: ResonanceDimensionSchema, required: true, default: () => ({}) },
  month: { type: ResonanceDimensionSchema, required: true, default: () => ({}) },
  day: { type: ResonanceDimensionSchema, required: true, default: () => ({}) },
  hour: { type: ResonanceDimensionSchema, required: true, default: () => ({}) }
}, { _id: false });

const JupiterSchema = new mongoose.Schema({
  currentPosition: { type: String, default: '岁在鹑火（柳宿·离）', maxlength: 100 },
  effect: { type: String, default: '今年火旺水弱，行事宜藏', maxlength: 200 }
}, { _id: false });

const CelestialSchema = new mongoose.Schema({
  star: { type: StarSchema, required: true, default: () => ({}) },
  bond: { type: BondSchema, required: true, default: () => ({}) },
  resonance: { type: ResonanceSchema, required: true, default: () => ({}) },
  jupiter: { type: JupiterSchema, required: true, default: () => ({}) }
}, { _id: false });

module.exports = {
  StarSchema,
  BondSchema,
  ResonanceDimensionSchema,
  ResonanceSchema,
  JupiterSchema,
  CelestialSchema
};
