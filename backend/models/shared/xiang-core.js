const mongoose = require('mongoose');
const { CANONICAL_STAR_MAP } = require('../../../public/js/shared/star-canonical-v1');

// D1-1：应物预留共享 Schema 的默认坎同样只取 canonical，不另养旧亮度。
const DEFAULT_KAN_STAR = CANONICAL_STAR_MAP['坎'];

// ═══════════════════════════════════════════════════════════════
// 共享象核子模块 — xiang-core.js
// ═══════════════════════════════════════════════════════════════
// 提取自：backend/models/character.js（Agent-O1 v1.0）
// 用途：角色（言者）与应物（默者）共用同一套象核语法
// 哲学：言默二象，共用象核 —— 角色以 dialogue 主动言，应物以 reflect 默然照
// ═══════════════════════════════════════════════════════════════

// ───────────────────────────────────────────────────────────────
// 一、卦象子 Schema（HexagramSchema）
// ───────────────────────────────────────────────────────────────
// 使用：角色本命卦 / 应物本铸卦
// 来源：character.js congenital.hexagram + 架构文档 upperTrigram/lowerTrigram

/**
 * 卦象子 Schema —— 三爻之上卦/下卦组合，构成六十四卦之一
 * @typedef {Object} Hexagram
 * @property {String} upperTrigram - 上卦（如"坎"）—— 角色的"外壳"、外在表现
 * @property {String} lowerTrigram - 下卦（如"坎"）—— 角色的"内核"、内在本质
 * @property {String} name - 卦名（如"坎为水"）
 * @property {String} symbol - 卦符（如"☵☵"）
 * @property {Number} primordialNumber - 先天数（如 6）
 * @property {String} shaoYongPosition - 邵雍方位（如"北方·冬·子夜"）
 */
const HexagramSchema = new mongoose.Schema({
  upperTrigram: {
    type: String,
    default: '',
    enum: ['乾', '坤', '震', '巽', '坎', '离', '艮', '兑', '']
  },
  lowerTrigram: {
    type: String,
    default: '',
    enum: ['乾', '坤', '震', '巽', '坎', '离', '艮', '兑', '']
  },
  name: { type: String, default: '' },
  symbol: { type: String, default: '' },
  primordialNumber: { type: Number, default: 0 },
  shaoYongPosition: { type: String, default: '' }
}, { _id: false });

// ───────────────────────────────────────────────────────────────
// 二、皇极坐标子 Schema（SpacetimeSchema）
// ───────────────────────────────────────────────────────────────
// 使用：角色生辰皇极坐标 / 应物铸成皇极坐标
// 来源：八字命盘施工文档 §2.1（皇极历完整九层级）
// 层级：元(L8) → 会(L7) → 运(L6) → 世(L5) → 年(L4) → 月(L3) → 日(L2) → 辰(L1)

/**
 * 皇极坐标子 Schema —— 皇极经世书时空坐标
 * @typedef {Object} Spacetime
 * @property {Number} origin - 元 (L8) · 预留
 * @property {Number} epoch - 会 (L7) · 预留
 * @property {Number} cycle - 运 (L6) · 预留
 * @property {Number} era - 世 (L5) · 预留
 * @property {Number} year - 年 (L4)
 * @property {Number} month - 月 (L3)
 * @property {Number} day - 日 (L2)
 * @property {Number} hour - 辰 (L1) · 内部 0-23
 */
const SpacetimeSchema = new mongoose.Schema({
  origin: { type: Number, default: 1, min: 1 },
  epoch:  { type: Number, default: 1, min: 1 },
  cycle:  { type: Number, default: 1, min: 1 },
  era:    { type: Number, default: 1, min: 1 },
  year:   { type: Number, default: 1, min: 1 },
  month:  { type: Number, default: 1, min: 1, max: 12 },
  day:    { type: Number, default: 1, min: 1, max: 30 },
  hour:   { type: Number, default: 0, min: 0, max: 23 }
}, { _id: false });

// ───────────────────────────────────────────────────────────────
// 三、命盘子 Schema（MingPanSchema）—— v2.0 器灵命盘预留
// ───────────────────────────────────────────────────────────────
// 使用：角色先天八字命盘 / 应物器灵命盘（v2.0 开启）
// 来源：character.js 第55-111行（Agent-H v1.0）
// 预留：应物 mingPan 字段默认 null，v2.0 高阶应物（镇派神器等）可开启

/**
 * 八字柱 Schema —— 年柱/月柱/日柱/时柱的单柱结构
 * @typedef {Object} BaziPillar
 */
const BaziPillarSchema = new mongoose.Schema({
  gan: { type: String, default: '' },
  zhi: { type: String, default: '' },
  element: { type: String, default: '' },
  nayin: { type: String, default: '' }
}, { _id: false });

/**
 * 八字四柱 Schema
 * @typedef {Object} BaziSchema
 */
const BaziSchema = new mongoose.Schema({
  year:  { type: BaziPillarSchema, default: () => ({}) },
  month: { type: BaziPillarSchema, default: () => ({}) },
  day:   { type: BaziPillarSchema, default: () => ({}) },
  hour:  { type: BaziPillarSchema, default: () => ({}) }
}, { _id: false });

/**
 * 命宫/身宫 Schema
 * @typedef {Object} MingGongSchema
 */
const MingGongSchema = new mongoose.Schema({
  gan: { type: String, default: '' },
  zhi: { type: String, default: '' },
  hexagram: { type: String, default: '' },
  position: { type: String, default: '' },
  description: { type: String, default: '' }
}, { _id: false });

/**
 * 大限步骤 Schema
 * @typedef {Object} DaXianStepSchema
 */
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

/**
 * 起运信息 Schema
 * @typedef {Object} QiYunSchema
 */
const QiYunSchema = new mongoose.Schema({
  direction: { type: String, default: '顺行' },
  startAge: { type: Number, default: 0 },
  solarTerm: { type: String, default: '' },
  daysToNextTerm: { type: Number, default: 0 }
}, { _id: false });

/**
 * 命盘主 Schema —— 完整先天八字命盘结构
 * @typedef {Object} MingPanSchema
 * @property {Spacetime} birthTime - 出生时间（皇极坐标）
 * @property {BaziSchema} bazi - 八字四柱
 * @property {MingGongSchema} mingGong - 命宫
 * @property {MingGongSchema} shenGong - 身宫
 * @property {DaXianStepSchema[]} daXian - 大限（十年一步，共12步）
 * @property {QiYunSchema} qiYun - 起运信息
 * @property {Object} daXianConfig - 大限配置
 */
const MingPanSchema = new mongoose.Schema({
  birthTime: {
    year:   { type: Number, default: 1 },
    month:  { type: Number, default: 1 },
    day:    { type: Number, default: 1 },
    hour:   { type: Number, default: 0 }
  },
  bazi: { type: BaziSchema, default: () => ({}) },
  mingGong: { type: MingGongSchema, default: () => ({}) },
  shenGong: { type: MingGongSchema, default: () => ({}) },
  daXian: { type: [DaXianStepSchema], default: [] },
  qiYun: { type: QiYunSchema, default: () => ({}) },
  daXianConfig: {
    stepYears: { type: Number, default: 100 }
  }
}, { _id: false });

// ───────────────────────────────────────────────────────────────
// 四、命星子 Schema（CelestialSchema）—— v2.0 应物命星预留
// ───────────────────────────────────────────────────────────────
// 使用：角色命星系统 / 应物命星（v2.0 天材地宝开启）
// 来源：character.js 第7-49行（Agent-F v1.0）
// 预留：应物 celestial 字段默认 null，v2.0 国器/天材地宝可开启

/**
 * 命星本体 Schema —— 北斗七星
 * @typedef {Object} StarSchema
 */
const StarSchema = new mongoose.Schema({
  name: { type: String, required: true, default: DEFAULT_KAN_STAR.name, enum: [
    '北斗第一星·天枢', '北斗第二星·天璇', '北斗第三星·天玑',
    '北斗第四星·天权', '北斗第五星·玉衡', '北斗第六星·开阳', '北斗第七星·摇光'
  ]},
  alias: { type: String, required: true, default: DEFAULT_KAN_STAR.alias, enum: ['贪狼', '巨门', '禄存', '文曲', '廉贞', '武曲', '破军'] },
  hexagram: { type: String, required: true, default: DEFAULT_KAN_STAR.hexagram, enum: ['乾', '坤', '震', '巽', '坎', '离', '艮', '兑'] },
  element: { type: String, required: true, default: DEFAULT_KAN_STAR.element, enum: ['金', '木', '水', '火', '土'] },
  nature: { type: String, required: true, default: DEFAULT_KAN_STAR.nature, enum: ['健', '顺', '动', '入', '陷', '丽', '止', '悦', '变化'] },
  position: { type: String, required: true, default: DEFAULT_KAN_STAR.position, enum: ['东方', '南方', '西方', '北方', '中央', '东北', '西南', '东南', '西北'] },
  brightness: { type: String, required: true, default: DEFAULT_KAN_STAR.brightness, enum: ['恒亮', '变星', '隐现'] }
}, { _id: false });

/**
 * 命星羁绊 Schema
 * @typedef {Object} BondSchema
 */
const BondSchema = new mongoose.Schema({
  acquiredAt: { type: String, required: true, default: '出生时刻', enum: ['出生时刻', '觉醒之时', '遇劫之际', '拜师之日', '契约之刻', '未知'] },
  manifestation: { type: String, required: true, default: '足跟刺痛时星隐现', maxlength: 200 },
  strength: { type: Number, required: true, default: 0.5, min: 0, max: 1 }
}, { _id: false });

/**
 * 共振维度 Schema —— 单维度（年/月/日/时）的 boost/suppress 配置
 * @typedef {Object} ResonanceDimensionSchema
 */
const ResonanceDimensionSchema = new mongoose.Schema({
  boost: { type: [String], required: true, default: [] },
  suppress: { type: [String], required: true, default: [] },
  description: { type: String, required: true, default: '', maxlength: 300 }
}, { _id: false });

/**
 * 四维共振 Schema —— 年/月/日/时
 * @typedef {Object} ResonanceSchema
 */
const ResonanceSchema = new mongoose.Schema({
  year:  { type: ResonanceDimensionSchema, required: true, default: () => ({}) },
  month: { type: ResonanceDimensionSchema, required: true, default: () => ({}) },
  day:   { type: ResonanceDimensionSchema, required: true, default: () => ({}) },
  hour:  { type: ResonanceDimensionSchema, required: true, default: () => ({}) }
}, { _id: false });

/**
 * 岁星占位 Schema
 * @typedef {Object} JupiterSchema
 */
const JupiterSchema = new mongoose.Schema({
  currentPosition: { type: String, required: true, default: '岁在鹑火（柳宿·离）', maxlength: 100 },
  effect: { type: String, required: true, default: '今年火旺水弱，行事宜藏', maxlength: 200 }
}, { _id: false });

/**
 * 命星主 Schema —— 完整命星系统（星体/羁绊/共振/岁星）
 * @typedef {Object} CelestialSchema
 * @property {StarSchema} star - 命星本体
 * @property {BondSchema} bond - 命星羁绊
 * @property {ResonanceSchema} resonance - 四柱共振规则
 * @property {JupiterSchema} jupiter - 岁星占位
 */
const CelestialSchema = new mongoose.Schema({
  star: { type: StarSchema, required: true, default: () => ({}) },
  bond: { type: BondSchema, required: true, default: () => ({}) },
  resonance: { type: ResonanceSchema, required: true, default: () => ({}) },
  jupiter: { type: JupiterSchema, required: true, default: () => ({}) }
}, { _id: false });

// ═══════════════════════════════════════════════════════════════
// 导出
// ═══════════════════════════════════════════════════════════════

module.exports = {
  // 核心共享 Schema（角色 & 应物共用）
  HexagramSchema,
  SpacetimeSchema,

  // 预留 Schema（v2.0 启用）
  MingPanSchema,
  CelestialSchema,

  // 内部子 Schema（如需在其他模块中复用）
  BaziPillarSchema,
  BaziSchema,
  MingGongSchema,
  DaXianStepSchema,
  QiYunSchema,
  StarSchema,
  BondSchema,
  ResonanceSchema,
  ResonanceDimensionSchema,
  JupiterSchema
};
