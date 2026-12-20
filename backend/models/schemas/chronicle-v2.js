const mongoose = require('mongoose');

// ═══════════════════════════════════════════════════════════
// Chronicle V2 共享子Schema（P1-17 拆分）
// ═══════════════════════════════════════════════════════════

const SpacetimeSchema = new mongoose.Schema({
  origin: { type: Number, index: true },
  epoch: { type: Number, index: true },
  cycle: { type: Number, index: true },
  era: { type: Number, index: true },
  year: { type: Number, index: true },
  month: { type: Number, index: true },
  day: { type: Number, index: true },
  hour: { type: Number, index: true },
  moment: { type: Number, index: true },
  hourName: String,
  sceneId: String,
  calendarName: String
}, { _id: false });

const ExperienceMetaSchema = new mongoose.Schema({
  impactScore: { type: Number, min: 0, max: 1, default: 0 },
  isCoreMoment: { type: Boolean, default: false },
  isManual: { type: Boolean, default: false },
  dimensions: {
    emotion: { type: Number, min: 0, max: 1, default: 0 },
    relationship: { type: Number, min: 0, max: 1, default: 0 },
    physical: { type: Number, min: 0, max: 1, default: 0 },
    faction: { type: Number, min: 0, max: 1, default: 0 },
    item: { type: Number, min: 0, max: 1, default: 0 }
  }
}, { _id: false });

const AuraFieldSchema = new mongoose.Schema({
  embedding: {
    vector: [Number],
    model: String,
    generatedAt: Date
  },
  auraSignature: {
    temperature: { type: String, enum: ['热', '温', '凉', '寒', '极寒'] },
    space: { type: String, enum: ['开阔', '半开', '封闭', '地下'] },
    danger: { type: String, enum: ['安', '慎', '险', '危', '死'] },
    light: { type: String, enum: ['明', '微', '晦', '暗'] },
    sound: { type: String, enum: ['喧', '闹', '静', '寂'] },
    touch: { type: String, enum: ['润', '温', '涩', '冰'] }
  },
  resonanceField: {
    resonanceNodes: [Number],
    interferencePattern: String,
    fieldStrength: Number
  }
}, { _id: false });

const BeadManifestSchema = new mongoose.Schema({
  flesh: {
    rawText: { type: String, default: '' },
    checksum: { type: String, default: '' },
    archivedAt: { type: Date, default: null },
    recallToken: { type: String, default: '' },
    layerStatus: { type: String, default: 'hot' }
  },
  form: {
    who: [{ type: Object }],
    what: [{ type: Object }],
    where: [{ type: Object }],
    when: [{ type: Object }],
    how: [{ type: Object }],
    confidence: { type: Number, default: 0.0 },
    extractorVersion: { type: String, default: '' }
  },
  aura: {
    hexagram: { type: String, default: '' },
    hostLine: { type: Number, default: -1 },
    guestLine: { type: Number, default: -1 },
    yaoStates: { type: [Number], default: [0, 0, 0, 0, 0, 0] },
    changedHexagram: { type: String, default: '' },
    elementProfile: { type: Object, default: {} },
    strengthProfile: { type: Object, default: {} }
  },
  celestial: {
    dominantHexagram: { type: String, default: '' },
    dominantWeather: { type: String, default: '' },
    snapshotCount: { type: Number, default: 0 },
    hexagramDistribution: { type: Object, default: {} },
    weatherDistribution: { type: Object, default: {} }
  }
}, { _id: false });

const YaoProfileSchema = new mongoose.Schema({
  hexagram: { type: String, default: '' },
  // I2-OLDBUG-D：builder 原已写这四键，但 strict 曾静默剥掉（characterId 补不回；
  // symbol/hostLine/guestLine 靠 prompt 重 derive 掩盖）。现显式声明为可选持久字段。
  // ⚠ hostLine/guestLine 不给 default -1：undefined 才触发 PromptAssembler 的 derive 降级。
  characterId: { type: String },
  symbol: { type: String },
  hostLine: { type: Number },
  guestLine: { type: Number },
  // I2b-OLDBUG-F3：缺卦兼容占位（旧 hexagram='坎'）不得被新读面当成真卦；只在新写时标。
  hexagramFallback: { type: Boolean },
  yaoArray: { type: [Number], default: [0, 0, 0, 0, 0, 0] },
  yaoOffsets: { type: [Number], default: [] },
  birthSnapshot: {
    yaoArray: { type: [Number], default: [] },
    yaoOffsets: { type: [Number], default: [] },
    lines: { type: [String], default: [] },
    version: { type: Number, default: 1 },
    // TD-QIANLONG-YAOFACE-Q1（2026-09-06 雷定音·封珠即凝失效修复·方案①）：
    // at 原 {type:Date} 生产端写的是皇极经世时间对象（mingPan.birthTime·{origin,epoch,cycle,era,year,month,day,hour}）——
    // 见 yaoProfileBuilder.js 的 `YaoProfileBuilder.fromCharacter` 与 qianlongService.js 的
    // `generateFrameworkBeads`（两生产者同源同式：`at: character?.mingPan?.birthTime ?? null`）。Date 型对 Object cast 失败
    // → ChronicleV2 validation failed: birthSnapshot.at Cast to date failed → 角色对话珠 record 抛错 → 封珠即凝被跳过。
    // 改 Mixed：at 语义=出生时刻快照（可存皇极经世对象）·与生产写口对齐·恢复角色对话珠写入+封珠即凝。
    at: { type: mongoose.Schema.Types.Mixed, default: null }
  },
  trajectory: [{
    date: { type: Date, default: Date.now },
    trigger: { type: String, default: '' },
    preHexagram: { type: String, default: '' },
    postHexagram: { type: String, default: '' },
    offsetIndex: { type: Number, default: -1 }
  }],
  wuxing: {
    baseElement: { type: String, default: '' },
    // I1 canonical：卦宫五行。baseElement 是 legacy（旧义=上卦/空），不改义。
    palaceElement: { type: String, default: '' },
    // I2 时令快照（可选）：{ target, level, factors[] }；只由显式 gameTime 产出，不存 strengthScore。
    seasonStrength: { type: mongoose.Schema.Types.Mixed },
    // I2b-OLDBUG-F4：无时令/推导失败时 strengthLevel 用 neutral 占位，此标记区分「真 neutral 未算」。
    strengthFallback: { type: Boolean },
    lines: {
      type: [{
        lineIndex: { type: Number, required: true },
        element: { type: String, default: '' },
        strengthLevel: { type: String, default: 'neutral' },
        monthBaseline: { type: Number, default: 0.0 },
        dayBaseline: { type: Number, default: 0.0 },
        celestialOverride: { type: Boolean, default: false },
        celestialModifier: { type: String, default: '' }
      }],
      default: [
        { lineIndex: 0, element: '', strengthLevel: 'neutral', monthBaseline: 0.0, dayBaseline: 0.0, celestialOverride: false, celestialModifier: '' },
        { lineIndex: 1, element: '', strengthLevel: 'neutral', monthBaseline: 0.0, dayBaseline: 0.0, celestialOverride: false, celestialModifier: '' },
        { lineIndex: 2, element: '', strengthLevel: 'neutral', monthBaseline: 0.0, dayBaseline: 0.0, celestialOverride: false, celestialModifier: '' },
        { lineIndex: 3, element: '', strengthLevel: 'neutral', monthBaseline: 0.0, dayBaseline: 0.0, celestialOverride: false, celestialModifier: '' },
        { lineIndex: 4, element: '', strengthLevel: 'neutral', monthBaseline: 0.0, dayBaseline: 0.0, celestialOverride: false, celestialModifier: '' },
        { lineIndex: 5, element: '', strengthLevel: 'neutral', monthBaseline: 0.0, dayBaseline: 0.0, celestialOverride: false, celestialModifier: '' }
      ]
    }
  },
  nayia: {
    mapId: { type: String, default: '' },
    lines: {
      type: [{
        lineIndex: { type: Number, required: true },
        stemBranch: { type: String, default: '' },
        relationType: { type: String, default: '' },
        isHost: { type: Boolean, default: false },
        isGuest: { type: Boolean, default: false }
      }],
      default: [
        { lineIndex: 0, stemBranch: '', relationType: '', isHost: false, isGuest: false },
        { lineIndex: 1, stemBranch: '', relationType: '', isHost: false, isGuest: false },
        { lineIndex: 2, stemBranch: '', relationType: '', isHost: false, isGuest: false },
        { lineIndex: 3, stemBranch: '', relationType: '', isHost: false, isGuest: false },
        { lineIndex: 4, stemBranch: '', relationType: '', isHost: false, isGuest: false },
        { lineIndex: 5, stemBranch: '', relationType: '', isHost: false, isGuest: false }
      ]
    }
  },
  contextHint: {
    type: String,
    default: 'generic',
    enum: ['character', 'scene', 'object', 'world', 'faction', 'generic']
  },
  prophecyHint: { type: String, default: '' },
  karmicWeight: { type: Number, default: 0 },
  // DENUM-2026-0714：允许 pre('init') 在读取旧数据时标记需要重建，
  // 供 chronicleService._buildBead 识别并兜底重建完整 yaoProfile。
  _needsRebuild: { type: Boolean },

  // ═══ P2 23号文档补全：爻位演化语义 ═══
  narrativeArc: { type: String, default: '' },
  shiftDirection: { type: String, enum: ['趋于完整', '趋于破碎', '未变', '振荡', ''], default: '' },
  preManifest: { type: String, default: '' },
  postManifest: { type: String, default: '' },

  // ═══ P2-5 23号文档补全：场域卦象四层 ═══
  fieldHexagram: {
    temporal:  { name: { type: String, default: '' }, symbol: { type: String, default: '' } },
    spatial:   { name: { type: String, default: '' }, symbol: { type: String, default: '' } },
    celestial: { name: { type: String, default: '' }, symbol: { type: String, default: '' } },
    composite: { name: { type: String, default: '' }, symbol: { type: String, default: '' }, generationMethod: { type: String, enum: ['rule_based', 'ai_derive', ''], default: 'rule_based' } }
  }
}, { _id: false });

module.exports = {
  SpacetimeSchema,
  ExperienceMetaSchema,
  AuraFieldSchema,
  BeadManifestSchema,
  YaoProfileSchema
};
