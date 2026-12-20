/**
 * celestialEngine.js — 天象推导引擎
 *
 * 职责：将游戏时间映射为传统中国历法中的天象卦象、五行旺衰、天气状态，
 *       通过加权合成算法产出主卦与完整气色描述。
 *
 * 设计原则：
 *   - 纯查表，零外部依赖
 *   - 纯函数，确定性输出
 *   - 单次查询 < 1ms
 *   - 常量集中，代码自解释
 *
 * @version 1.0.0
 * @module services/celestialEngine
 * @pure
 */

'use strict';

const Logger = require('../utils/logger');
const normalizeCharacterData = require('../utils/normalizeCharacterData');
const { withDerivedObservationProtocol } = require('../utils/observationProtocolFallback');

// ─────────────────────────────────────────
// 模块级日志前缀
// ─────────────────────────────────────────
const LOG_PREFIX = '[CelestialEngine]';

// ═══════════════════════════════════════════
// 第一部分：十二时辰气色表
// ═══════════════════════════════════════════
const HOUR_QI_TABLE = [
  { hour: 0,  branch: '子', element: '水', hex: '坎', qi: '太阴', keywords: ['阴极', '潜藏', '深渊'], description: '子夜阴极，万物潜藏，如沉深渊，水性当令', atmosphere: '漆黑寂静，寒露凝结，水生之时' },
  { hour: 1,  branch: '丑', element: '土', hex: '艮', qi: '太阴', keywords: ['萌动', '蓄力', '暗涌'], description: '丑时寒凝，艮土蓄力，阳气暗涌未发', atmosphere: '寒气刺骨，霜华满地，土中藏水' },
  { hour: 2,  branch: '寅', element: '木', hex: '震', qi: '厥阴', keywords: ['初生', '萌蘖', '雷动'], description: '寅时平旦，震雷将动，甲木初生', atmosphere: '晨曦微露，霜气未消，木气始发' },
  { hour: 3,  branch: '卯', element: '木', hex: '震', qi: '厥阴', keywords: ['阳明', '生发', '蓬勃'], description: '卯时日出，震木当令，万物蓬勃生发', atmosphere: '旭日东升，霞光万道，木旺至极' },
  { hour: 4,  branch: '辰', element: '土', hex: '巽', qi: '少阴', keywords: ['浸润', '运化', '和舒'], description: '辰时早食，巽风化土，湿气渐生', atmosphere: '和风拂面，朝露未晞，土气运化' },
  { hour: 5,  branch: '巳', element: '火', hex: '巽', qi: '少阴', keywords: ['温煦', '上升', '腾焰'], description: '巳时日中之前，巽风助火，温煦上升', atmosphere: '阳光渐炽，和风送暖，火始生明' },
  { hour: 6,  branch: '午', element: '火', hex: '离', qi: '少阳', keywords: ['阳极', '炎上', '明丽'], description: '午时日中，离火当令，阳极明丽', atmosphere: '烈日当空，炎气蒸腾，火旺至极' },
  { hour: 7,  branch: '未', element: '土', hex: '坤', qi: '少阳', keywords: ['暑退', '化育', '承载'], description: '未时日昳，坤土化育，暑气渐收', atmosphere: '余热未散，土气承载，化育万物' },
  { hour: 8,  branch: '申', element: '金', hex: '兑', qi: '阳明', keywords: ['肃杀', '收敛', '金鸣'], description: '申时晡食，兑金始生，肃杀之气渐起', atmosphere: '秋风初至，金气肃杀，万物收敛' },
  { hour: 9,  branch: '酉', element: '金', hex: '兑', qi: '阳明', keywords: ['肃降', '密藏', '锋锐'], description: '酉时日入，兑金当令，肃降密藏', atmosphere: '夕阳西下，金辉满地，金旺至极' },
  { hour: 10, branch: '戌', element: '土', hex: '乾', qi: '太阳', keywords: ['闭藏', '戍守', '终结'], description: '戌时黄昏，乾天闭藏，戍守终结', atmosphere: '暮色四合，寒气渐侵，土中藏金' },
  { hour: 11, branch: '亥', element: '水', hex: '乾', qi: '太阳', keywords: ['归藏', '潜龙', '人定'], description: '亥时人定，乾天归藏，壬水潜生', atmosphere: '夜深人静，万籁俱寂，水气暗滋' }
];

// ═══════════════════════════════════════════
// 第二部分：四季卦象表（含长夏）
// ═══════════════════════════════════════════
const SEASON_HEXAGRAM_TABLE = [
  { season: '春',   months: [1, 2, 3],       hex: '震', element: '木', trigram: '☳', celestialColor: '青碧', imagery: '春雷惊蛰，万物出乎震，草木萌动，龙蛇起陆', atmosphere: '温润生发，东风解冻，蛰虫始振', keywords: ['雷动', '生发', '萌蘖', '东风'], douDirection: '东', monthPhases: { 1: '孟春·雷在地中', 2: '仲春·雷出地奋', 3: '季春·雷雨并作' } },
  { season: '夏',   months: [4, 5, 6],       hex: '离', element: '火', trigram: '☲', celestialColor: '朱赤', imagery: '夏火炽盛，日在中天，万物相见乎离，光明遍照', atmosphere: '炎上蒸腾，暑气弥漫，万物繁茂', keywords: ['炎上', '明丽', '炽盛', '南风'], douDirection: '南', monthPhases: { 4: '孟夏·火始燃', 5: '仲夏·日中天', 6: '季夏·火生土' } },
  { season: '长夏', months: [6],              hex: '坤', element: '土', trigram: '☷', celestialColor: '黄土', imagery: '长夏湿土，坤德载物，致役乎坤，万物致养', atmosphere: '湿热交蒸，土气运化，稼穑乃登', keywords: ['承载', '运化', '湿蒸', '中土'], douDirection: '中', monthPhases: { 6: '长夏·土旺四季' } },
  { season: '秋',   months: [7, 8, 9],       hex: '兑', element: '金', trigram: '☱', celestialColor: '素白', imagery: '秋兑肃杀，金气收敛，说言乎兑，万物收成', atmosphere: '清凉肃降，西风萧瑟，露结为霜', keywords: ['肃杀', '收敛', '收成', '西风'], douDirection: '西', monthPhases: { 7: '孟秋·凉风至', 8: '仲秋·白露降', 9: '季秋·霜始凝' } },
  { season: '冬',   months: [10, 11, 12],    hex: '坎', element: '水', trigram: '☵', celestialColor: '玄黑', imagery: '冬坎闭藏，水冰地坼，劳乎坎，万物归根', atmosphere: '寒冷闭藏，北风凛冽，水冰地坼', keywords: ['闭藏', '归根', '冰坚', '北风'], douDirection: '北', monthPhases: { 10: '孟冬·水始冰', 11: '仲冬·日南至', 12: '季冬·岁将终' } }
];

// ═══════════════════════════════════════════
// 第三部分：月相卦象表
// ═══════════════════════════════════════════
const MOON_PHASE_HEXAGRAM_TABLE = [
  { phase: '朔月',     dayRange: [1, 1],   yinYang: '纯阴',   hex: '坤', trigramPair: ['坤', '坤'], celestialFeature: '日月合朔，阴阳交泰之初，混沌未分', keywords: ['混沌', '潜龙', '勿用', '合朔'], description: '朔日，日月同宫，月华隐匿，坤德载物，君子以厚德载物', qiField: { light: 0.1, yin: 1.0, yang: 0.0 } },
  { phase: '上蛾眉月', dayRange: [2, 3],   yinYang: '阴渐消', hex: '复', trigramPair: ['坤', '震'], celestialFeature: '微光初现，如蛾眉之细，一阳来复', keywords: ['初生', '来复', '微明'], description: '蛾眉初现，震雷潜于坤地之下，阳气来复，万物萌动之始', qiField: { light: 0.2, yin: 0.8, yang: 0.2 } },
  { phase: '上弦月',   dayRange: [7, 8],   yinYang: '阴阳平', hex: '泰', trigramPair: ['坤', '乾'], celestialFeature: '半轮明月，阴阳各半，天地交泰', keywords: ['平衡', '交泰', '亨通'], description: '上弦半明，乾天坤地交泰，阴阳调和，万物亨通', qiField: { light: 0.5, yin: 0.5, yang: 0.5 } },
  { phase: '渐盈月',   dayRange: [9, 11],  yinYang: '阳渐长', hex: '夬', trigramPair: ['兑', '乾'], celestialFeature: '月轮渐满，光明渐盛，阳刚决阴', keywords: ['渐盈', '决断', '盛明'], description: '月渐盈满，兑泽乾天，阳刚之气决去残阴，光明渐进', qiField: { light: 0.7, yin: 0.3, yang: 0.7 } },
  { phase: '望月',     dayRange: [14, 16], yinYang: '纯阳之候', hex: '乾', trigramPair: ['乾', '乾'], celestialFeature: '月满中天，华光遍照，阳极将返', keywords: ['圆满', '极盛', '中天', '将返'], description: '望日，月满则亏，乾天纯阳，阳极将返，天道忌满', qiField: { light: 1.0, yin: 0.0, yang: 1.0 } },
  { phase: '渐亏月',   dayRange: [17, 19], yinYang: '阳渐消', hex: '姤', trigramPair: ['乾', '巽'], celestialFeature: '月轮初亏，阴风始起，一阴初生', keywords: ['初亏', '遇合', '阴生'], description: '月渐亏缺，巽风生于乾天之下，一阴来姤，遇合之始', qiField: { light: 0.7, yin: 0.3, yang: 0.6 } },
  { phase: '下弦月',   dayRange: [22, 23], yinYang: '阴阳平', hex: '否', trigramPair: ['乾', '坤'], celestialFeature: '下弦半明，阴阳背离，天地不交', keywords: ['闭塞', '不交', '守成'], description: '下弦反照，乾天坤地不交，阴阳背离，万物闭塞', qiField: { light: 0.5, yin: 0.5, yang: 0.4 } },
  { phase: '下蛾眉月', dayRange: [26, 27], yinYang: '阴渐盛', hex: '剥', trigramPair: ['艮', '坤'], celestialFeature: '残月如钩，阴盛剥阳，几尽复生', keywords: ['剥蚀', '将尽', '残明'], description: '蛾眉残月，艮山坤地，阴气剥蚀残阳，光明将尽而复生之机暗藏', qiField: { light: 0.2, yin: 0.9, yang: 0.1 } },
  { phase: '晦月',     dayRange: [28, 30], yinYang: '纯阴',   hex: '坤', trigramPair: ['坤', '坤'], celestialFeature: '月华尽敛，日月将再合朔，晦极将明', keywords: ['晦极', '将明', '终而复始'], description: '晦日，月尽于坤，晦极将明，终而复始，天道轮回', qiField: { light: 0.05, yin: 1.0, yang: 0.0 } }
];

// ═══════════════════════════════════════════
// 第四部分：天气卦象编码表
// ═══════════════════════════════════════════
const WEATHER_HEXAGRAM_TABLE = [
  { weather: '晴',   code: 'CLEAR',    hex: '乾', element: '金', trigramPair: ['乾', '乾'], imagery: '天行健，君子以自强不息。晴空万里，天道光明', sceneAtmosphere: '明朗开阔，视野极佳，万物清晰可见，天地澄澈', battleEffect: { accuracy: 10, vision: 20, morale: 5 }, qiField: { temperature: 25, humidity: 40, light: 100, sound: 30, danger: 5, space: '开阔' }, keywords: ['明朗', '刚健', '清澈', '光明'] },
  { weather: '阴',   code: 'OVERCAST', hex: '坤', element: '土', trigramPair: ['坤', '坤'], imagery: '地势坤，君子以厚德载物。密云不雨，含章可贞', sceneAtmosphere: '阴沉压抑，天地昏暗，万物轮廓模糊，湿气弥漫', battleEffect: { accuracy: -5, vision: -10, morale: -3 }, qiField: { temperature: 18, humidity: 75, light: 25, sound: 20, danger: 10, space: '幽闭' }, keywords: ['沉郁', '承载', '晦暗', '隐忍'] },
  { weather: '雨',   code: 'RAIN',     hex: '坎', element: '水', trigramPair: ['坎', '坎'], imagery: '水洊至，习坎。君子以常德行，习教事。雨润万物，坎险在前', sceneAtmosphere: '雨声淅沥，道路泥泞，视野受阻，湿气浸衣，水声不绝', battleEffect: { accuracy: -10, vision: -15, movement: -20, morale: -2 }, qiField: { temperature: 15, humidity: 95, light: 35, sound: 60, danger: 20, space: '狭湿' }, keywords: ['润泽', '险陷', '流动', '寒凉'] },
  { weather: '风',   code: 'WIND',     hex: '巽', element: '木', trigramPair: ['巽', '巽'], imagery: '随风巽，君子以申命行事。风行天下，无物不入', sceneAtmosphere: '风声呼啸，衣袂翻飞，尘沙迷眼，草木披靡', battleEffect: { accuracy: -15, range: 10, movement: 10 }, qiField: { temperature: 20, humidity: 50, light: 70, sound: 80, danger: 15, space: '动荡' }, keywords: ['入伏', '动荡', '不定', '渗透'] },
  { weather: '雷',   code: 'THUNDER',  hex: '震', element: '木', trigramPair: ['震', '震'], imagery: '洊雷震，君子以恐惧修省。迅雷烈风，震惊百里', sceneAtmosphere: '电光裂空，雷声轰鸣，天地震动，万物惊骇', battleEffect: { morale: -10, accuracy: -5, fear: 20, critical: 5 }, qiField: { temperature: 28, humidity: 80, light: 90, sound: 100, danger: 40, space: '震恐' }, keywords: ['震动', '惊骇', '奋发', '突变'] },
  { weather: '雾',   code: 'FOG',      hex: '蒙', element: '水', trigramPair: ['艮', '坎'], imagery: '山下出泉，蒙。君子以果行育德。雾锁重山，蒙昧不明', sceneAtmosphere: '雾霭弥漫，咫尺难辨，方向迷失，声影皆藏', battleEffect: { accuracy: -25, vision: -30, stealth: 20, morale: -5 }, qiField: { temperature: 12, humidity: 100, light: 10, sound: 15, danger: 35, space: '迷蒙' }, keywords: ['蒙昧', '迷失', '隐匿', '混沌'] },
  { weather: '雪',   code: 'SNOW',     hex: '蹇', element: '水', trigramPair: ['坎', '艮'], imagery: '山上有水，蹇。君子以反身修德。雪拥蓝关，马不前', sceneAtmosphere: '飞雪漫天，天地一白，严寒彻骨，道路阻绝', battleEffect: { movement: -30, accuracy: -15, endurance: -20, morale: -8 }, qiField: { temperature: -10, humidity: 60, light: 70, sound: 10, danger: 45, space: '阻绝' }, keywords: ['蹇难', '纯静', '阻绝', '严凝'] },
  { weather: '雷雨', code: 'STORM',    hex: '解', element: '水', trigramPair: ['震', '坎'], imagery: '雷雨作，解。君子以赦过宥罪。阴阳交争，天地解而雷雨作', sceneAtmosphere: '狂风暴雨，电闪雷鸣，天翻地覆，毁物伤人', battleEffect: { morale: -15, accuracy: -20, movement: -25, danger: 30 }, qiField: { temperature: 22, humidity: 100, light: 50, sound: 100, danger: 80, space: '崩坏' }, keywords: ['解缓', '剧变', '涤荡', '交争'] }
];

// ═══════════════════════════════════════════
// 第五部分：天气状态机转移矩阵
// ═══════════════════════════════════════════
const WEATHER_CODES = ['CLEAR', 'OVERCAST', 'RAIN', 'WIND', 'THUNDER', 'FOG', 'SNOW', 'STORM'];
const WEATHER_NAMES = ['晴', '阴', '雨', '风', '雷', '雾', '雪', '雷雨'];

const WEATHER_TRANSITION_MATRIX = {
  CLEAR:    [60, 20,  5,  5,  0,  5,  0,  5],
  OVERCAST: [15, 55, 15,  5,  0, 10,  0,  0],
  RAIN:     [ 5, 15, 50,  0,  0, 10,  5, 15],
  WIND:     [15, 10,  0, 55,  5,  5,  0, 10],
  THUNDER:  [ 5,  5,  0, 15, 45,  0,  0, 30],
  FOG:      [ 5, 20, 15,  5,  0, 50,  0,  5],
  SNOW:     [ 0, 15, 20,  0,  0,  5, 55,  5],
  STORM:    [ 5, 10, 25, 10, 15,  5,  0, 30]
};

const SEASON_HARMONY_RULES = {
  '春':   { CLEAR: 5, WIND: 5, THUNDER: 5, SNOW: -10, STORM: 2 },
  '夏':   { CLEAR: 5, RAIN: 5, THUNDER: 5, SNOW: -15, STORM: 8 },
  '长夏': { CLEAR: -5, FOG: 10, RAIN: 5, SNOW: -5 },
  '秋':   { CLEAR: 5, WIND: 10, FOG: 5, RAIN: -5, SNOW: 2 },
  '冬':   { CLEAR: -10, SNOW: 15, FOG: 5, RAIN: -5, THUNDER: -5 }
};

const HOUR_HARMONY_RULES = {
  DAY:   { CLEAR: 5, FOG: -5, THUNDER: 3, SNOW: -3 },
  NIGHT: { CLEAR: -5, FOG: 5, OVERCAST: 5, THUNDER: 2 }
};

// ═══════════════════════════════════════════
// 第六部分：六十四卦速查表
// ═══════════════════════════════════════════
const TRIGRAM_INDEX = { '乾': 0, '☰': 0, '兑': 1, '☱': 1, '离': 2, '☲': 2, '震': 3, '☳': 3, '巽': 4, '☴': 4, '坎': 5, '☵': 5, '艮': 6, '☶': 6, '坤': 7, '☷': 7 };
const TRIGRAM_NAMES = ['乾', '兑', '离', '震', '巽', '坎', '艮', '坤'];
const TRIGRAM_SYMBOLS = ['☰', '☱', '☲', '☳', '☴', '☵', '☶', '☷'];

const HEXAGRAM_64 = [
  ['乾',   '履',   '同人', '无妄', '姤',   '讼',   '遁',   '否'],
  ['夬',   '兑',   '革',   '随',   '大过', '困',   '咸',   '萃'],
  ['大有', '睽',   '离',   '噬嗑', '鼎',   '未济', '旅',   '晋'],
  ['大壮', '归妹', '丰',   '震',   '恒',   '解',   '小过', '豫'],
  ['小畜', '中孚', '家人', '益',   '巽',   '涣',   '渐',   '观'],
  ['需',   '节',   '既济', '屯',   '井',   '坎',   '蹇',   '比'],
  ['大畜', '损',   '贲',   '颐',   '蛊',   '蒙',   '艮',   '剥'],
  ['泰',   '临',   '明夷', '复',   '升',   '师',   '谦',   '坤']
];

const HEXAGRAM_64_INFO = {
  '乾': { order: 1, virtue: '元亨利贞', alias: '乾为天', element: '金' },
  '坤': { order: 2, virtue: '元亨利牝马之贞', alias: '坤为地', element: '土' },
  '屯': { order: 3, virtue: '元亨利贞', alias: '水雷屯', element: '水' },
  '蒙': { order: 4, virtue: '亨', alias: '山水蒙', element: '水' },
  '需': { order: 5, virtue: '有孚光亨', alias: '水天需', element: '水' },
  '讼': { order: 6, virtue: '有孚窒惕', alias: '天水讼', element: '水' },
  '师': { order: 7, virtue: '贞丈人吉', alias: '地水师', element: '水' },
  '比': { order: 8, virtue: '吉原筮', alias: '水地比', element: '水' },
  '小畜':{ order: 9, virtue: '亨密云不雨', alias: '风天小畜', element: '木' },
  '履': { order: 10, virtue: '虎尾不咥', alias: '天泽履', element: '金' },
  '泰': { order: 11, virtue: '小往大来吉亨', alias: '地天泰', element: '土' },
  '否': { order: 12, virtue: '大往小来', alias: '天地否', element: '金' },
  '同人':{ order: 13, virtue: '于野亨利涉', alias: '天火同人', element: '火' },
  '大有':{ order: 14, virtue: '元亨', alias: '火天大有', element: '火' },
  '谦': { order: 15, virtue: '亨君子有终', alias: '地山谦', element: '土' },
  '豫': { order: 16, virtue: '利建侯行师', alias: '雷地豫', element: '木' },
  '随': { order: 17, virtue: '元亨利贞', alias: '泽雷随', element: '金' },
  '蛊': { order: 18, virtue: '元亨利涉', alias: '山风蛊', element: '木' },
  '临': { order: 19, virtue: '元亨利贞', alias: '地泽临', element: '土' },
  '观': { order: 20, virtue: '盥而不荐', alias: '风地观', element: '木' },
  '噬嗑':{ order: 21, virtue: '亨利用狱', alias: '火雷噬嗑', element: '火' },
  '贲': { order: 22, virtue: '亨小利有攸往', alias: '山火贲', element: '火' },
  '剥': { order: 23, virtue: '不利有攸往', alias: '山地剥', element: '土' },
  '复': { order: 24, virtue: '亨出入无疾', alias: '地雷复', element: '水' },
  '无妄':{ order: 25, virtue: '元亨利贞', alias: '天雷无妄', element: '金' },
  '大畜':{ order: 26, virtue: '利贞不家食', alias: '山天大畜', element: '土' },
  '颐': { order: 27, virtue: '贞吉观颐', alias: '山雷颐', element: '土' },
  '大过':{ order: 28, virtue: '栋挠利有攸往', alias: '泽风大过', element: '金' },
  '坎': { order: 29, virtue: '有孚维心亨', alias: '坎为水', element: '水' },
  '离': { order: 30, virtue: '利贞亨畜牝牛', alias: '离为火', element: '火' },
  '咸': { order: 31, virtue: '亨利贞取女吉', alias: '泽山咸', element: '金' },
  '恒': { order: 32, virtue: '亨无咎利贞', alias: '雷风恒', element: '木' },
  '遁': { order: 33, virtue: '亨小利贞', alias: '天山遁', element: '金' },
  '大壮':{ order: 34, virtue: '利贞', alias: '雷天大壮', element: '木' },
  '晋': { order: 35, virtue: '康侯用锡马蕃庶', alias: '火地晋', element: '火' },
  '明夷':{ order: 36, virtue: '利艰贞', alias: '地火明夷', element: '水' },
  '家人':{ order: 37, virtue: '利女贞', alias: '风火家人', element: '木' },
  '睽': { order: 38, virtue: '小事吉', alias: '火泽睽', element: '火' },
  '蹇': { order: 39, virtue: '利西南不利东北', alias: '水山蹇', element: '水' },
  '解': { order: 40, virtue: '利西南无所往', alias: '雷水解', element: '木' },
  '损': { order: 41, virtue: '有孚元吉', alias: '山泽损', element: '土' },
  '益': { order: 42, virtue: '利有攸往', alias: '风雷益', element: '木' },
  '夬': { order: 43, virtue: '扬于王庭', alias: '泽天夬', element: '金' },
  '姤': { order: 44, virtue: '女壮勿用取女', alias: '天风姤', element: '金' },
  '萃': { order: 45, virtue: '亨利贞', alias: '泽地萃', element: '金' },
  '升': { order: 46, virtue: '元亨用见大人', alias: '地风升', element: '木' },
  '困': { order: 47, virtue: '亨贞大人吉', alias: '泽水困', element: '金' },
  '井': { order: 48, virtue: '改邑不改井', alias: '水风井', element: '水' },
  '革': { order: 49, virtue: '已日乃孚', alias: '泽火革', element: '金' },
  '鼎': { order: 50, virtue: '元吉亨', alias: '火风鼎', element: '火' },
  '震': { order: 51, virtue: '亨震来虩虩', alias: '震为雷', element: '木' },
  '艮': { order: 52, virtue: '艮其背不获其身', alias: '艮为山', element: '土' },
  '渐': { order: 53, virtue: '女归吉利贞', alias: '风山渐', element: '木' },
  '归妹':{ order: 54, virtue: '征凶无攸利', alias: '雷泽归妹', element: '木' },
  '丰': { order: 55, virtue: '亨王假之', alias: '雷火丰', element: '木' },
  '旅': { order: 56, virtue: '小亨旅贞吉', alias: '火山旅', element: '火' },
  '巽': { order: 57, virtue: '小亨利有攸往', alias: '巽为风', element: '木' },
  '兑': { order: 58, virtue: '亨利贞', alias: '兑为泽', element: '金' },
  '涣': { order: 59, virtue: '亨利贞', alias: '风水涣', element: '木' },
  '节': { order: 60, virtue: '亨苦节不可贞', alias: '水泽节', element: '水' },
  '中孚':{ order: 61, virtue: '豚鱼吉利涉', alias: '风泽中孚', element: '木' },
  '小过':{ order: 62, virtue: '亨利贞', alias: '雷山小过', element: '木' },
  '既济':{ order: 63, virtue: '亨小利贞', alias: '水火既济', element: '水' },
  '未济':{ order: 64, virtue: '亨小狐汔济', alias: '火水未济', element: '火' }
};

// ═══════════════════════════════════════════
// 第七部分：五行生克关系
// ═══════════════════════════════════════════
const FIVE_ELEMENTS = ['木', '火', '土', '金', '水'];

const ELEMENT_GENERATES = {
  '木': { generates: '火', generatedBy: '水', overcomes: '土', overcomeBy: '金' },
  '火': { generates: '土', generatedBy: '木', overcomes: '金', overcomeBy: '水' },
  '土': { generates: '金', generatedBy: '火', overcomes: '水', overcomeBy: '木' },
  '金': { generates: '水', generatedBy: '土', overcomes: '木', overcomeBy: '火' },
  '水': { generates: '木', generatedBy: '金', overcomes: '火', overcomeBy: '土' }
};

const ELEMENT_TRIGRAM_MAP = { '木': ['震', '巽'], '火': ['离'], '土': ['坤', '艮'], '金': ['乾', '兑'], '水': ['坎'] };

const ELEMENT_SEASON_STRENGTH = {
  '春':   { '木': '旺', '火': '相', '土': '死', '金': '囚', '水': '休' },
  '夏':   { '木': '休', '火': '旺', '土': '相', '金': '死', '水': '囚' },
  '长夏': { '木': '囚', '火': '休', '土': '旺', '金': '相', '水': '死' },
  '秋':   { '木': '死', '火': '囚', '土': '休', '金': '旺', '水': '相' },
  '冬':   { '木': '相', '火': '死', '土': '囚', '金': '休', '水': '旺' }
};
const STRENGTH_ORDER = ['旺', '相', '休', '囚', '死'];

// ═══════════════════════════════════════════
// 第八部分：错卦表（阴阳全变）
// ═══════════════════════════════════════════
const OPPOSITE_TRIGRAM = {
  '乾': '坤', '☰': '☷', '坤': '乾', '☷': '☰',
  '震': '巽', '☳': '☴', '巽': '震', '☴': '☳',
  '坎': '离', '☵': '☲', '离': '坎', '☲': '☵',
  '艮': '兑', '☶': '☱', '兑': '艮', '☱': '☶'
};

// ═══════════════════════════════════════════
// 第九部分：合成权重与辅助常量
// ═══════════════════════════════════════════
const COMPOSITE_WEIGHTS = { day: 0.50, hour: 0.25, month: 0.15, year: 0.10 };

const DOU_HANDLE_TABLE = [
  { month: 1,  direction: '东北', hexagram: '震', angle: 45 },
  { month: 2,  direction: '东',   hexagram: '震', angle: 90 },
  { month: 3,  direction: '东南', hexagram: '巽', angle: 135 },
  { month: 4,  direction: '东南', hexagram: '巽', angle: 135 },
  { month: 5,  direction: '南',   hexagram: '离', angle: 180 },
  { month: 6,  direction: '南',   hexagram: '离', angle: 180 },
  { month: 7,  direction: '西南', hexagram: '坤', angle: 225 },
  { month: 8,  direction: '西',   hexagram: '兑', angle: 270 },
  { month: 9,  direction: '西',   hexagram: '兑', angle: 270 },
  { month: 10, direction: '西北', hexagram: '乾', angle: 315 },
  { month: 11, direction: '北',   hexagram: '坎', angle: 0 },
  { month: 12, direction: '东北', hexagram: '震', angle: 45 }
];

const QI_FIELD_DEFAULTS = { temperature: 20, humidity: 50, light: 50, sound: 30, danger: 10, space: '寻常' };

// ═══════════════════════════════════════════
// v2.0 新增：预计算表
// ═══════════════════════════════════════════

/** 月令—地支—元素映射表（公历月份驱动） */
const MONTH_TO_BRANCH_TABLE = [
  { month: 1,  branch: '寅', element: '木' },
  { month: 2,  branch: '卯', element: '木' },
  { month: 3,  branch: '辰', element: '土' },
  { month: 4,  branch: '巳', element: '火' },
  { month: 5,  branch: '午', element: '火' },
  { month: 6,  branch: '未', element: '土' },
  { month: 7,  branch: '申', element: '金' },
  { month: 8,  branch: '酉', element: '金' },
  { month: 9,  branch: '戌', element: '土' },
  { month: 10, branch: '亥', element: '水' },
  { month: 11, branch: '子', element: '水' },
  { month: 12, branch: '丑', element: '土' }
];

/** 八卦线位映射（从下往上：初爻=index0，阳=1，阴=0） */
const TRIGRAM_LINE_BITS = {
  '乾': [1, 1, 1], '兑': [1, 1, 0], '离': [1, 0, 1], '震': [1, 0, 0],
  '巽': [0, 1, 1], '坎': [0, 1, 0], '艮': [0, 0, 1], '坤': [0, 0, 0]
};

/** 六十四卦 → 上下卦反向映射（模块加载时预计算） */
const HEXAGRAM_TO_TRIGRAMS = {};
for (let upperIdx = 0; upperIdx < 8; upperIdx++) {
  for (let lowerIdx = 0; lowerIdx < 8; lowerIdx++) {
    const hexName = HEXAGRAM_64[upperIdx][lowerIdx];
    HEXAGRAM_TO_TRIGRAMS[hexName] = {
      upper: TRIGRAM_NAMES[upperIdx],
      lower: TRIGRAM_NAMES[lowerIdx]
    };
  }
}

/** 元素互动关系 → 强弱度档映射 */
const RELATION_TO_STRENGTH = {
  '同':   { level: '旺', value: 1.00 },
  '被生': { level: '相', value: 0.75 },
  '生':   { level: '休', value: 0.50 },
  '被克': { level: '囚', value: 0.25 },
  '克':   { level: '死', value: 0.00 }
};

/** 地支到元素映射 */
const BRANCH_TO_ELEMENT = {
  '子': '水', '丑': '土', '寅': '木', '卯': '木',
  '辰': '土', '巳': '火', '午': '火', '未': '土',
  '申': '金', '酉': '金', '戌': '土', '亥': '水'
};

/** 非法输入标记（单例） */
const INVALID = Object.freeze({ _type: 'INVALID' });


// ═══════════════════════════════════════════
// 辅助函数
// ═══════════════════════════════════════════

/**
 * 确定性字符串哈希（32位FNV-1a变体）
 * @pure
 */
function hashString(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0; // 转为无符号32位
}

/**
 * 确定性选择
 * @pure
 */
function deterministicSelect(probabilities, seed) {
  const normalizedSeed = seed % 100;
  let cumulative = 0;
  for (let i = 0; i < probabilities.length; i++) {
    cumulative += probabilities[i];
    if (normalizedSeed < cumulative) return i;
  }
  return probabilities.length - 1;
}

/**
 * 查找季节条目
 * @pure
 */
function findSeasonEntry(month) {
  for (const entry of SEASON_HEXAGRAM_TABLE) {
    if (entry.months.includes(month)) return entry;
  }
  return null;
}

/**
 * 查找月相条目
 * @pure
 */
function findMoonPhaseEntry(day) {
  for (const entry of MOON_PHASE_HEXAGRAM_TABLE) {
    if (day >= entry.dayRange[0] && day <= entry.dayRange[1]) return entry;
  }
  return MOON_PHASE_HEXAGRAM_TABLE[MOON_PHASE_HEXAGRAM_TABLE.length - 1];
}

// ═══════════════════════════════════════════
// 导出函数实现
// ═══════════════════════════════════════════

/**
 * 推导年象：四季卦象 + 北斗指向
 * @pure
 * @param {number} month - 农历月份（1~12）
 */
function deriveYearHexagram(month) {
  if (month < 1 || month > 12) {
    throw new RangeError(`月份必须在 1~12 之间，收到: ${month}`);
  }
  const seasonEntry = findSeasonEntry(month);
  const douEntry = DOU_HANDLE_TABLE[month - 1];
  return {
    hex: seasonEntry.hex,
    element: seasonEntry.element,
    season: seasonEntry.season,
    douHandle: {
      direction: douEntry.direction,
      hexagram: douEntry.hexagram,
      angle: douEntry.angle
    },
    celestialColor: seasonEntry.celestialColor,
    imagery: seasonEntry.imagery,
    keywords: [...seasonEntry.keywords]
  };
}

/**
 * 推导月象：月相卦象
 * @pure
 * @param {number} day - 农历日期（1~30）
 */
function deriveMonthHexagram(day) {
  if (day < 1 || day > 30) {
    throw new RangeError(`农历日期必须在 1~30 之间，收到: ${day}`);
  }
  const phaseEntry = findMoonPhaseEntry(day);
  return {
    hex: phaseEntry.hex,
    trigramPair: [...phaseEntry.trigramPair],
    phase: phaseEntry.phase,
    yinYang: phaseEntry.yinYang,
    imagery: phaseEntry.celestialFeature,
    qiField: { ...phaseEntry.qiField }
  };
}

/**
 * 推导辰象：十二时辰气色
 * @pure
 * @param {number} hourIndex - 时辰索引（0~11）
 */
function deriveHourHexagram(hourIndex) {
  if (hourIndex < 0 || hourIndex > 11) {
    throw new RangeError(`时辰索引必须在 0~11 之间，收到: ${hourIndex}`);
  }
  const entry = HOUR_QI_TABLE[hourIndex];
  return {
    hex: entry.hex,
    branch: entry.branch,
    qi: entry.qi,
    element: entry.element,
    keywords: [...entry.keywords],
    description: entry.description,
    atmosphere: entry.atmosphere
  };
}

/**
 * 推导日象：天气卦象（状态机驱动）
 * @pure
 */
function deriveDayHexagram(gameTime, regionPath, recentEvents) {
  const { season, hourIndex, day } = gameTime;
  // 防御性兜底：currentWeather 缺失时默认 CLEAR
  const currentWeather = gameTime.currentWeather || 'CLEAR';

  // 获取基础概率
  const baseProbs = WEATHER_TRANSITION_MATRIX[currentWeather];
  if (!baseProbs) {
    throw new Error(`未知天气代码: ${currentWeather}`);
  }

  // 复制数组
  let adjusted = [...baseProbs];

  // 季节调和
  const seasonRule = SEASON_HARMONY_RULES[season] || {};
  for (const [code, offset] of Object.entries(seasonRule)) {
    const idx = WEATHER_CODES.indexOf(code);
    if (idx >= 0) adjusted[idx] += offset;
  }

  // 时辰调和
  const hourLabel = (hourIndex >= 5 && hourIndex <= 10) ? 'DAY' : 'NIGHT';
  const hourRule = HOUR_HARMONY_RULES[hourLabel] || {};
  for (const [code, offset] of Object.entries(hourRule)) {
    const idx = WEATHER_CODES.indexOf(code);
    if (idx >= 0) adjusted[idx] += offset;
  }

  // 事件偏移
  if (Array.isArray(recentEvents)) {
    for (const event of recentEvents) {
      switch (event) {
        case '大旱': adjusted[0] += 20; adjusted[2] -= 10; break;
        case '洪水': adjusted[2] += 20; adjusted[0] -= 10; break;
        case '龙脉觉醒': adjusted[4] += 10; adjusted[7] += 10; break;
        case '大旱三年': adjusted[0] += 30; adjusted[2] -= 15; adjusted[6] -= 15; break;
      }
    }
  }

  // 裁剪归一化
  adjusted = adjusted.map(p => Math.max(0, Math.min(p, 80)));
  const total = adjusted.reduce((a, b) => a + b, 0);
  const normalized = adjusted.map(p => Math.round(p / total * 1000) / 10);

  // 确定性选择
  const seed = hashString(`${day}:${season}:${hourIndex}`);
  const selectedIdx = deterministicSelect(normalized, seed);
  const nextCode = WEATHER_CODES[selectedIdx];

  // 查天气表
  const weatherEntry = WEATHER_HEXAGRAM_TABLE.find(w => w.code === nextCode);

  return {
    hex: weatherEntry.hex,
    weather: weatherEntry.weather,
    weatherCode: nextCode,
    transition: {
      from: WEATHER_NAMES[WEATHER_CODES.indexOf(currentWeather)],
      to: weatherEntry.weather,
      harmony: `${season}令${hourLabel === 'DAY' ? '昼' : '夜'}`
    },
    element: weatherEntry.element,
    qiField: { ...weatherEntry.qiField }
  };
}

/**
 * 六十四卦速查
 * @pure
 */
function lookupHexagram(upperTrigram, lowerTrigram) {
  const outerIdx = TRIGRAM_INDEX[upperTrigram];
  const innerIdx = TRIGRAM_INDEX[lowerTrigram];
  if (outerIdx === undefined) throw new Error(`未知上卦: ${upperTrigram}`);
  if (innerIdx === undefined) throw new Error(`未知下卦: ${lowerTrigram}`);
  const name = HEXAGRAM_64[outerIdx][innerIdx];
  const info = HEXAGRAM_64_INFO[name] || { order: 0, virtue: '未知', alias: '未知', element: '未知' };
  return {
    name, alias: info.alias, order: info.order,
    virtue: info.virtue, element: info.element,
    symbol: TRIGRAM_SYMBOLS[outerIdx] + TRIGRAM_SYMBOLS[innerIdx]
  };
}

/**
 * 五行生克关系查询
 * @pure
 */
function getElementRelation(elementA, elementB) {
  const infoA = ELEMENT_GENERATES[elementA];
  if (!infoA) throw new Error(`未知五行: ${elementA}`);
  if (infoA.generates === elementB) return { relation: '生', direction: 'A生B', text: `${elementA}生${elementB}` };
  if (infoA.generatedBy === elementB) return { relation: '被生', direction: 'B生A', text: `${elementB}生${elementA}` };
  if (infoA.overcomes === elementB) return { relation: '克', direction: 'A克B', text: `${elementA}克${elementB}` };
  if (infoA.overcomeBy === elementB) return { relation: '被克', direction: 'B克A', text: `${elementB}克${elementA}` };
  return { relation: '平', direction: '无关', text: `${elementA}与${elementB}无相干` };
}

/**
 * 加权合成主卦
 * @pure
 */
function mergeHexagrams(weightedHexagrams) {
  if (!Array.isArray(weightedHexagrams) || weightedHexagrams.length === 0) {
    throw new Error('加权卦象数组不能为空');
  }
  const totalWeight = weightedHexagrams.reduce((sum, w) => sum + (w.weight || 0), 0);
  if (Math.abs(totalWeight - 1.0) > 0.001) {
    throw new Error(`权重之和必须等于 1.0，实际: ${totalWeight}`);
  }

  // 五行加权投票
  const elementScores = { '木': 0, '火': 0, '土': 0, '金': 0, '水': 0 };
  for (const { element, weight } of weightedHexagrams) {
    if (elementScores[element] !== undefined) {
      elementScores[element] += weight;
      const mother = ELEMENT_GENERATES[element]?.generatedBy;
      const overcomer = ELEMENT_GENERATES[element]?.overcomeBy;
      if (mother && elementScores[mother] > 0) elementScores[element] += weight * 0.1;
      if (overcomer && elementScores[overcomer] > 0) elementScores[element] -= weight * 0.1;
    }
  }

  // 主五行
  let dominantElement = '木', maxScore = -1;
  for (const [el, score] of Object.entries(elementScores)) {
    if (score > maxScore) { maxScore = score; dominantElement = el; }
  }

  // 排序取上下卦
  const sorted = [...weightedHexagrams].sort((a, b) => b.weight - a.weight);
  const upperTrigram = sorted[0].hex;
  const lowerTrigram = sorted[1] ? sorted[1].hex : sorted[0].hex;

  // 查六十四卦
  const hexResult = lookupHexagram(upperTrigram, lowerTrigram);

  // 匹配主卦
  const matching = sorted.filter(w => w.element === dominantElement);
  const dominantTrigram = matching.length > 0 ? matching[0].hex : sorted[0].hex;

  // 合成气场
  const keys = ['temperature', 'humidity', 'light', 'sound', 'danger'];
  const mergedQiField = {};
  for (const key of keys) {
    mergedQiField[key] = Math.round(
      weightedHexagrams.reduce((sum, w) => sum + ((w.qiField?.[key] || 0) * w.weight), 0) * 10
    ) / 10;
  }
  mergedQiField.space = sorted[0].qiField?.space || '寻常';

  return {
    trigram: dominantTrigram,
    hexagram: hexResult.name,
    element: dominantElement,
    upperTrigram, lowerTrigram,
    qiField: mergedQiField,
    composition: weightedHexagrams.map(w => ({
      layer: w.layer || 'unknown', hex: w.hex, weight: w.weight
    })),
    elementScores: { ...elementScores }
  };
}

/**
 * 描述生成
 * @pure
 */
function generateCelestialDescription(layers) {
  const { year, month, day, hour } = layers;
  const parts = [];
  if (year) parts.push(`${year.season}令${year.hex}卦，北斗指${year.douHandle?.direction || '中'}`);
  if (month) parts.push(`${month.phase}${month.hex}卦`);
  if (day) parts.push(`${day.weather}天气${day.hex}卦`);
  if (hour) parts.push(`${hour.branch}时${hour.hex}卦，${hour.element}旺`);
  return parts.join('；') + '。';
}

/**
 * 推导完整天象
 * @pure
 */
function deriveCurrentCelestial(gameTime, regionPath, recentEvents) {
  Logger.debug(`${LOG_PREFIX} 开始推导天象: day=${gameTime?.day}, month=${gameTime?.month}, hour=${gameTime?.hourIndex}`);

  // 各层推导
  const yearLayer = deriveYearHexagram(gameTime.month);
  const monthLayer = deriveMonthHexagram(gameTime.lunarDay);
  const dayLayer = deriveDayHexagram(gameTime, regionPath || [], recentEvents || []);
  const hourLayer = deriveHourHexagram(gameTime.hourIndex);

  // 构建加权数组
  // 天气层：雾/雪/雷雨等天气的 hex 是六十四卦名（蒙/蹇/解），需映射为单卦
  const dayHex = TRIGRAM_INDEX[dayLayer.hex] !== undefined
    ? dayLayer.hex
    : (ELEMENT_TRIGRAM_MAP[dayLayer.element]?.[0] || '乾');
  const monthHex = TRIGRAM_INDEX[monthLayer.hex] !== undefined
    ? monthLayer.hex
    : (HEXAGRAM_64_INFO[monthLayer.hex]?.element
        ? ELEMENT_TRIGRAM_MAP[HEXAGRAM_64_INFO[monthLayer.hex].element]?.[0]
        : null) || '乾';

  const weightedHexagrams = [
    { hex: dayHex, element: dayLayer.element, weight: COMPOSITE_WEIGHTS.day, qiField: dayLayer.qiField, layer: 'day' },
    { hex: hourLayer.hex, element: hourLayer.element, weight: COMPOSITE_WEIGHTS.hour, qiField: { temperature: 20, humidity: 50, light: hourLayer.hex === '离' ? 80 : hourLayer.hex === '坎' ? 20 : 50, sound: 30, danger: 10, space: '寻常' }, layer: 'hour' },
    { hex: monthHex, element: HEXAGRAM_64_INFO[monthLayer.hex]?.element || '木', weight: COMPOSITE_WEIGHTS.month, qiField: { temperature: 20, humidity: 50, light: (monthLayer.qiField?.light || 0.5) * 100, sound: 30, danger: 10, space: '寻常' }, layer: 'month' },
    { hex: yearLayer.hex, element: yearLayer.element, weight: COMPOSITE_WEIGHTS.year, qiField: { temperature: yearLayer.element === '火' ? 30 : yearLayer.element === '水' ? 5 : 20, humidity: 50, light: 50, sound: 30, danger: 10, space: '寻常' }, layer: 'year' }
  ];

  // 合成
  const composite = mergeHexagrams(weightedHexagrams);

  // 描述
  const layers = { year: yearLayer, month: monthLayer, day: dayLayer, hour: hourLayer };
  const description = generateCelestialDescription(layers);

  const result = {
    layers: {
      year: { hex: yearLayer.hex, douHandle: yearLayer.douHandle, season: yearLayer.season, element: yearLayer.element },
      month: { hex: monthLayer.hex, phase: monthLayer.phase, trigramPair: monthLayer.trigramPair },
      day: { hex: dayLayer.hex, weather: dayLayer.weather, weatherCode: dayLayer.weatherCode, transition: dayLayer.transition, element: dayLayer.element },
      hour: { hex: hourLayer.hex, branch: hourLayer.branch, qi: hourLayer.qi, element: hourLayer.element }
    },
    composite: {
      trigram: composite.trigram,
      hexagram: composite.hexagram,
      element: composite.element,
      description: description,
      atmosphere: `${hourLayer.atmosphere}；${dayLayer.weather}天气`,
      qiField: composite.qiField,
      composition: composite.composition
    }
  };

  Logger.debug(`${LOG_PREFIX} 天象推导完成: ${result.composite.hexagram}(${result.composite.element})`);
  return result;
}

/**
 * 刻象推导
 * @pure
 */
function deriveMomentHexagram(scene, celestial) {
  const SCENE_TYPE_TRIGRAM = { '战斗': '乾', '探索': '巽', '对话': '兑', '修炼': '艮', '交易': '坤', '疗伤': '坎', '炼丹': '离', '赶路': '震' };
  const SCENE_TERRAIN_TRIGRAM = { '山地': '艮', '泽畔': '兑', '林中': '巽', '平原': '坤', '河川': '坎', '火山': '离', '荒原': '乾', '沼泽': '坎', '雪峰': '艮', '洞窟': '坤', '城池': '坤', '古道': '震' };

  const upperTrigram = SCENE_TERRAIN_TRIGRAM[scene?.terrain] || SCENE_TYPE_TRIGRAM[scene?.type] || '乾';
  const lowerTrigram = celestial?.composite?.trigram || '乾';
  const hexResult = lookupHexagram(upperTrigram, lowerTrigram);
  const imagery = deriveMomentImagery(upperTrigram, lowerTrigram, celestial, scene);

  return {
    name: hexResult.name,
    symbol: hexResult.symbol,
    upperTrigram, lowerTrigram,
    imagery,
    primordialNumber: hexResult.order,
    alias: hexResult.alias
  };
}

/**
 * 象辞推导
 * @pure
 */
function deriveMomentImagery(upperTrigram, lowerTrigram, celestial, scene) {
  const hexResult = lookupHexagram(upperTrigram, lowerTrigram);
  const info = HEXAGRAM_64_INFO[hexResult.name] || {};
  const sceneType = scene?.type || '寻常';

  let prefix = '';
  switch (sceneType) {
    case '战斗': prefix = '战阵之中，'; break;
    case '探索': prefix = '探幽之际，'; break;
    case '对话': prefix = '对谈之间，'; break;
    case '修炼': prefix = '静修之时，'; break;
    default: prefix = '寻常时刻，';
  }

  return `${prefix}${info.alias || hexResult.name}。${info.virtue || ''}。${celestial?.composite?.description || ''}`;
}

/**
 * 场景叠加：天象对六爻视野的影响
 * @pure
 */
function applyCelestialToSixViews(sceneSixViews, celestial) {
  const { visual, auditory, olfactory, tactile, mental, spiritual } = sceneSixViews || {};
  const qiField = celestial?.composite?.qiField || QI_FIELD_DEFAULTS;

  const visualMod = qiField.light < 30 ? '昏暗不明，' : qiField.light > 80 ? '明光耀眼，' : qiField.light < 50 ? '微光朦胧，' : '';
  const auditoryMod = qiField.sound > 80 ? '轰鸣震耳，' : qiField.sound > 50 ? '嘈杂纷扰，' : qiField.sound < 10 ? '万籁俱寂，' : '';
  const tactileMod = qiField.temperature > 30 ? '炽热灼肤，' : qiField.temperature < 0 ? '凛冽刺骨，' : qiField.temperature < 10 ? '寒意侵肌，' : '';
  const olfactoryMod = qiField.humidity > 90 ? '水气弥漫，' : qiField.humidity < 20 ? '燥气干喉，' : '';

  return {
    visual: (visualMod + (visual || '') + `【光照${Math.round(qiField.light)}%】`).trim(),
    auditory: (auditoryMod + (auditory || '') + `【音量${Math.round(qiField.sound)}%】`).trim(),
    olfactory: (olfactoryMod + (olfactory || '') + `【湿度${Math.round(qiField.humidity)}%】`).trim(),
    tactile: (tactileMod + (tactile || '') + `【${Math.round(qiField.temperature)}℃】`).trim(),
    mental: ((mental || '') + `【天象:${celestial?.composite?.hexagram || ''}】`).trim(),
    spiritual: ((spiritual || '') + `【${celestial?.composite?.element || ''}气当令】`).trim(),
    modifiers: {
      light: Math.round((qiField.light || 50) - 50),
      sound: Math.round((qiField.sound || 30) - 30),
      temperature: Math.round((qiField.temperature || 20) - 20),
      danger: Math.round((qiField.danger || 10) - 10)
    }
  };
}

/**
 * 获取季节旺衰
 * @pure
 */
function getElementSeasonStrength(element, season) {
  const seasonTable = ELEMENT_SEASON_STRENGTH[season];
  if (!seasonTable) throw new Error(`未知季节: ${season}`);
  return seasonTable[element] || '平';
}

// ═══════════════════════════════════════════
// v2.0 新增：辅助函数
// ═══════════════════════════════════════════

/**
 * 统一输入预处理：ISO字符串或对象 → 皇极历对象或 INVALID
 * @pure
 */
function normalizeInput(dateInput) {
  if (dateInput === null || dateInput === undefined) return INVALID;

  let parsed = null;

  if (typeof dateInput === 'string') {
    // ISO 字符串："YYYY-MM-DD" 或 "YYYY-MM-DDTHH:mm:ss"
    const simpleMatch = dateInput.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const fullMatch = dateInput.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/);
    if (simpleMatch) {
      parsed = { year: +simpleMatch[1], month: +simpleMatch[2], day: +simpleMatch[3], hour: undefined };
    } else if (fullMatch) {
      parsed = { year: +fullMatch[1], month: +fullMatch[2], day: +fullMatch[3], hour: +fullMatch[4] };
    } else {
      return INVALID;
    }
  } else if (typeof dateInput === 'object' && !Array.isArray(dateInput)) {
    parsed = {
      year: dateInput.year,
      month: dateInput.month,
      day: dateInput.day,
      hour: dateInput.hour
    };
  } else {
    return INVALID;
  }

  const month = Math.floor(parsed.month);
  const day = Math.floor(parsed.day);
  // Y-12：null 是「未知辰」，不是子时0（Math.floor(null)=0）。与缺省 undefined 同路：不参与时辰层。
  const hour = parsed.hour === undefined || parsed.hour === null ? undefined : Math.floor(parsed.hour);

  if (!Number.isFinite(month) || month < 1 || month > 12) return INVALID;
  if (!Number.isFinite(day) || day < 1 || day > 31) return INVALID;
  // ★TD-CALIBER C-2（HOURCHEN·2026-09-13 雷定音）：`hour > 23` ⇒ **`> 11`**。
  //   全族口径 = **辰（0..11）**（与 baziEngine `deriveMingPan` 的 hour 校验（原 :679）、`gameTime.hour`、`HOUR_QI_TABLE` 下标同一坐标）
  //   ⇒ 12..23 不再"合法然后被折辰"，而是**显式 INVALID**（判例㉓：不猜来源、不折衷）。
  //   ★诚实标注：ISO 字符串路径（"YYYY-MM-DDTHH:mm:ss"）里的 **真 24h 时钟** `HH=12..23` 因此不再被接受；
  //     仓内**零调用方**传 ISO 串（全部传 `{year,month,day,hour}` 对象·dialogueContextBuilder `currentDate`（原 :377）由
  //     `gameTime` 构造）⇒ 无回归面。将来若确需 24h 时钟输入，须**另开显式转换入口**，不得在本处隐式折辰。
  if (hour !== undefined && (!Number.isFinite(hour) || hour < 0 || hour > 11)) return INVALID;

  return { year: parsed.year, month, day, hour };
}

/**
 * 八卦线位查询（0=初爻，1=二爻，2=三爻）
 * @pure
 */
function getLineBinary(trigramName, position) {
  const bits = TRIGRAM_LINE_BITS[trigramName];
  if (!bits || position < 0 || position > 2) return 0;
  return bits[position];
}

/**
 * 六十四卦名 → 6位线位数组（从下往上：初爻=index0）
 * @pure
 */
function getHexagramLineBits(hexName) {
  let pair = HEXAGRAM_TO_TRIGRAMS[hexName];
  // TD-P2 修复：别名（全称）回退——yaoProfile.hexagram 等携带全称（如「坎为水」「地风升」），
  // 主表以短名（「坎」「升」）为键，需经 HEXAGRAM_64_INFO.alias 反查短名。
  // 同时修复 xiangResonance scoreComplementary 在全称输入下恒得全零位的隐患。
  if (!pair) {
    for (const [shortName, info] of Object.entries(HEXAGRAM_64_INFO)) {
      if (info.alias === hexName) {
        pair = HEXAGRAM_TO_TRIGRAMS[shortName];
        break;
      }
    }
  }
  if (!pair) return [0, 0, 0, 0, 0, 0];
  const lowerBits = TRIGRAM_LINE_BITS[pair.lower] || [0, 0, 0];
  const upperBits = TRIGRAM_LINE_BITS[pair.upper] || [0, 0, 0];
  return [...lowerBits, ...upperBits];
}

/**
 * 日干支推算：简化算法，基于基准日 1984-02-02（甲子日）
 * @pure
 */
function deriveDayBranchElement(day, month, year) {
  const baseDate = Date.UTC(1984, 1, 2); // 1984-02-02 甲子日
  const targetDate = Date.UTC(year, month - 1, day);
  const diffDays = Math.round((targetDate - baseDate) / (1000 * 60 * 60 * 24));
  const branchIndex = ((diffDays % 12) + 12) % 12;
  const branches = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
  const branch = branches[branchIndex];
  return BRANCH_TO_ELEMENT[branch] || '土';
}

/**
 * 分数 → 五档强弱度离散化
 * @pure
 */
function scoreToLevel(score) {
  if (score >= 0.875) return '旺';
  if (score >= 0.625) return '相';
  if (score >= 0.375) return '休';
  if (score >= 0.125) return '囚';
  return '死';
}

/**
 * 3位线位数组 → 八卦索引（映射到 TRIGRAM_NAMES）
 * @pure
 */
function bitsToTrigramIndex(bits) {
  const key = `${bits[0]}${bits[1]}${bits[2]}`;
  const map = {
    '111': 0, '110': 1, '101': 2, '001': 3,
    '011': 4, '010': 5, '100': 6, '000': 7
  };
  return map[key] !== undefined ? map[key] : 7;
}

/**
 * 构建八卦详情对象（name/element/symbol）
 * @pure
 */
function buildTrigramDetail(trigramName) {
  const idx = TRIGRAM_INDEX[trigramName];
  const symbol = idx !== undefined ? TRIGRAM_SYMBOLS[idx] : '☷';
  for (const [elem, trigrams] of Object.entries(ELEMENT_TRIGRAM_MAP)) {
    if (trigrams.includes(trigramName)) {
      return { name: trigramName, element: elem, symbol };
    }
  }
  return { name: trigramName, element: '土', symbol };
}

/**
 * 元素互动关系查询（target 对 base 的关系）
 * 返回 { relation, level, value }
 * @pure
 */
function getElementRelationV2(targetElement, baseElement) {
  if (targetElement === baseElement) {
    return { relation: '同', ...RELATION_TO_STRENGTH['同'] };
  }
  const info = ELEMENT_GENERATES[targetElement];
  if (!info) return { relation: '同', ...RELATION_TO_STRENGTH['同'] };

  let relation;
  if (info.generates === baseElement) relation = '生';      // target 生 base
  else if (info.generatedBy === baseElement) relation = '被生'; // base 生 target
  else if (info.overcomes === baseElement) relation = '克';     // target 克 base
  else if (info.overcomeBy === baseElement) relation = '被克';  // base 克 target
  else relation = '同';

  return { relation, ...RELATION_TO_STRENGTH[relation] };
}

// ═══════════════════════════════════════════
// 第十部分：命星共振计算（Agent-G）
// ═══════════════════════════════════════════

/** 共振维度权重表 */
const RESONANCE_DIMENSION_WEIGHTS = {
  year:   { weight: 0.30, layerKey: 'year',  label: '年级共振' },
  month:  { weight: 0.25, layerKey: 'month', label: '月级共振' },
  day:    { weight: 0.35, layerKey: 'day',   label: '日级共振' },
  hour:   { weight: 0.25, layerKey: 'hour',  label: '辰级共振' }
};

/** 岁星克制惩罚值 */
const JUPITER_SUPPRESS_PENALTY = -0.20;

/** 羁绊强度调节系数 */
const BOND_STRENGTH_MULTIPLIER = 1.0;

/** 等级判定阈值 */
const RESONANCE_LEVEL_THRESHOLDS = {
  strong:     { min: 0.50, label: '强共振', description: '命星与天象高度共鸣，角色能力显著提升' },
  weak:       { min: 0.00, label: '弱共振', description: '命星与天象略有共鸣，角色能力微幅提升' },
  neutral:    { min: -0.50, label: '中性',  description: '命星与天象无显著共鸣，状态平稳' },
  suppressed: { min: -1.00, label: '压制',  description: '命星受天象压制，角色能力受到削弱' }
};

/** 羁绊修正倍率 */
const BOND_BONUS_RATES = {
  star_resonance:  0.25,
  star_suppressed: 0.20,
  weak_resonance:  0.15
};

/** 六爻身体映射 */
const YAO_BODY_MAP = {
  1: { position: 1, bodyCoordinate: '足跟',   classicName: '初爻' },
  2: { position: 2, bodyCoordinate: '膝弯',   classicName: '二爻' },
  3: { position: 3, bodyCoordinate: '腰脊',   classicName: '三爻' },
  4: { position: 4, bodyCoordinate: '心口',   classicName: '四爻' },
  5: { position: 5, bodyCoordinate: '咽喉',   classicName: '五爻' },
  6: { position: 6, bodyCoordinate: '灵台',   classicName: '上爻' }
};

/** 岁星十二次五行对照 */
const JUPITER_POSITION_ELEMENTS = {
  '岁在鹑火（柳宿·离）': '火',
  '岁在鹑尾（张宿·离）': '火',
  '岁在析木（尾宿·震）': '木',
  '岁在寿星（角宿·震）': '木',
  '岁在大梁（昴宿·兑）': '金',
  '岁在实沈（毕宿·兑）': '金',
  '岁在星纪（斗宿·坎）': '水',
  '岁在玄枵（女宿·坎）': '水',
  '岁在娵訾（室宿·坎）': '水',
  '岁在降娄（奎宿·艮）': '土',
  '岁在鹑首（井宿·坤）': '土'
};

/**
 * 计算角色命星与当前天象的共振状态
 * @pure
 */
function calculateStarResonance(character, celestial) {
  const celestialData = character?.objectAnchors?.celestial;
  if (!celestialData || !celestialData.star || !celestialData.resonance) {
    return {
      score: 0,
      level: 'neutral',
      descriptions: ['角色尚未觉醒命星，无共振效应'],
      breakdown: { year: 0, month: 0, day: 0, hour: 0, jupiter: 0 }
    };
  }

  const { star, bond, resonance, jupiter } = celestialData;
  const { layers } = celestial || {};
  const bondStrength = bond?.strength ?? 0.5;

  const dimensions = ['year', 'month', 'day', 'hour'];
  const dimScores = {};
  const dimDescriptions = [];

  for (const dim of dimensions) {
    const dimConfig = resonance[dim];
    const dimWeight = RESONANCE_DIMENSION_WEIGHTS[dim].weight;
    const layerData = layers?.[dim];

    if (!dimConfig || !layerData) {
      dimScores[dim] = 0;
      continue;
    }

    const celestialTags = new Set();
    if (layerData.hex)     celestialTags.add(layerData.hex);
    if (layerData.element) celestialTags.add(layerData.element);

    const boostMatches = dimConfig.boost?.filter(tag => celestialTags.has(tag)) || [];
    const suppressMatches = dimConfig.suppress?.filter(tag => celestialTags.has(tag)) || [];

    let dimScore = 0;
    if (boostMatches.length > 0 && suppressMatches.length === 0) {
      dimScore = +dimWeight;
    } else if (suppressMatches.length > 0 && boostMatches.length === 0) {
      dimScore = -dimWeight;
    } else if (boostMatches.length > 0 && suppressMatches.length > 0) {
      dimScore = dimWeight;
    }

    dimScores[dim] = dimScore;

    if (dimConfig.description) {
      const status = dimScore > 0 ? '【增益】' : dimScore < 0 ? '【压制】' : '【平相】';
      dimDescriptions.push(`${status}${RESONANCE_DIMENSION_WEIGHTS[dim].label}：${dimConfig.description}`);
    }
  }

  // 岁星克制检查
  let jupiterScore = 0;
  let jupiterDescription = '';
  const isJupiterSuppressing = checkJupiterSuppression(jupiter, star);
  if (isJupiterSuppressing) {
    jupiterScore = JUPITER_SUPPRESS_PENALTY;
    jupiterDescription = `岁星${jupiter?.currentPosition || '未知'}，五行克制${star.element}命星，全局压制 -${Math.abs(JUPITER_SUPPRESS_PENALTY)}`;
  } else if (jupiter?.currentPosition) {
    jupiterDescription = `岁星${jupiter.currentPosition}，与${star.element}命星无相克`;
  }

  // 计算总分
  const rawScore = dimScores.year + dimScores.month + dimScores.day + dimScores.hour + jupiterScore;
  const bondMultiplier = 0.5 + bondStrength * 0.5;
  let finalScore = rawScore * bondMultiplier;
  finalScore = Math.max(-1, Math.min(1, finalScore));

  // 判定等级
  let level = 'neutral';
  for (const [levelName, threshold] of Object.entries(RESONANCE_LEVEL_THRESHOLDS)) {
    if (finalScore >= threshold.min) {
      level = levelName;
      break;
    }
  }

  // 组装描述
  const descriptions = [...dimDescriptions];
  if (jupiterDescription) {
    descriptions.push(`【岁星】${jupiterDescription}`);
  }
  const levelInfo = RESONANCE_LEVEL_THRESHOLDS[level];
  descriptions.push(`【总评】${levelInfo.label}（score=${finalScore.toFixed(2)}）— ${levelInfo.description}`);

  return {
    score: finalScore,
    level: level,
    descriptions: descriptions,
    breakdown: {
      year: dimScores.year,
      month: dimScores.month,
      day: dimScores.day,
      hour: dimScores.hour,
      jupiter: jupiterScore,
      rawScore: rawScore,
      bondMultiplier: bondMultiplier
    }
  };
}

/**
 * 综合共振：命星共振 + 八字共振（Agent-H v1.0）
 * @param {Object} character - 角色文档
 * @param {Object} celestial - 当前天象
 * @returns {Object} { score, level, starResonance, baziResonance, descriptions }
 */
function calculateCompositeResonance(character, celestial) {
  // 命星共振（权重 60%）
  const starResonance = calculateStarResonance(character, celestial);

  // 八字共振（权重 40%）
  let baziResonance = { score: 0, level: 'neutral', description: '无命盘' };
  try {
    const baziEngine = require('./baziEngine');
    baziResonance = baziEngine.calculateBaziResonance(character.mingPan, celestial);
  } catch (e) {
    // baziEngine 未就绪，跳过
  }

  // 加权合并
  const compositeScore = starResonance.score * 0.6 + baziResonance.score * 0.4;
  const clampedScore = Math.max(-1, Math.min(1, compositeScore));

  let level = 'neutral';
  for (const [levelName, threshold] of Object.entries(RESONANCE_LEVEL_THRESHOLDS)) {
    if (clampedScore >= threshold.min) {
      level = levelName;
      break;
    }
  }

  const descriptions = [
    ...starResonance.descriptions,
    '【八字】' + (baziResonance.description || '无命盘')
  ];
  const levelInfo = RESONANCE_LEVEL_THRESHOLDS[level];
  descriptions.push(`【综合】${levelInfo.label}（score=${clampedScore.toFixed(2)}）— 命星${starResonance.score.toFixed(2)}×0.6 + 八字${baziResonance.score.toFixed(2)}×0.4`);

  return {
    score: clampedScore,
    level: level,
    starResonance,
    baziResonance,
    descriptions
  };
}

/**
 * 检查岁星是否克制命星
 * @pure
 */
function checkJupiterSuppression(jupiter, star) {
  if (!jupiter || !star) return false;

  // 方式1：直接通过位置查表
  const jupiterElement = JUPITER_POSITION_ELEMENTS[jupiter.currentPosition];
  if (jupiterElement && star.element) {
    const overcomes = { '金': '木', '木': '土', '土': '水', '水': '火', '火': '金' };
    if (overcomes[jupiterElement] === star.element) return true;
  }

  // 方式2：从 effect 文本解析
  if (!jupiter.effect || !star.element) return false;
  const effectText = jupiter.effect;
  const starElement = star.element;
  const overcomes = { '金': '木', '木': '土', '土': '水', '水': '火', '火': '金' };

  const elementStrengthPattern = /(金|木|水|火|土)[旺盛强]/g;
  let match;
  while ((match = elementStrengthPattern.exec(effectText)) !== null) {
    if (overcomes[match[1]] === starElement) return true;
  }

  const directSuppressionPattern = new RegExp(
    `${starElement}.*受克|克.*${starElement}|${starElement}.*弱|${starElement}.*衰`
  );
  if (directSuppressionPattern.test(effectText)) return true;

  return false;
}

/**
 * 确定性骰子
 * @pure
 */
function deterministicRoll(characterId, hourBranch) {
  const seed = hashString(`${characterId}:${hourBranch || '子'}`);
  return (seed % 1000) / 1000;
}

/**
 * 计算触发概率
 * @pure
 */
function calculateTriggerProbability(baseRate, bondStrength, type) {
  const maxBonus = BOND_BONUS_RATES[type] || 0;
  const bonus = (bondStrength ?? 0.5) * maxBonus;
  return Math.min(0.95, baseRate + bonus);
}

/**
 * 选择受影响的爻位
 * @pure
 */
function selectAffectedYao(characterId, triggerType, hourBranch) {
  const seed = hashString(`${characterId}:${triggerType}:${hourBranch || '子'}`);
  const position = (seed % 6) + 1;
  const mapped = YAO_BODY_MAP[position];
  return {
    position: mapped.position,
    bodyCoordinate: mapped.bodyCoordinate,
    classicName: mapped.classicName
  };
}

/**
 * 检查命星共振是否触发变爻
 * @pure
 */
function checkStarYaoTrigger(character, resonance, encounter, celestial) {
  const nullResult = {
    trigger: false,
    type: null,
    description: '',
    affectedYao: null,
    effect: {},
    rollResult: 0,
    rollThreshold: 0
  };

  if (!resonance || !encounter) {
    return nullResult;
  }
  if (resonance.level === 'neutral') {
    return { ...nullResult, description: '共振中性，无变爻触发条件' };
  }

  const bondStrength = character?.congenital?.objectAnchors?.celestial?.bond?.strength ?? 0.5;
  const characterId = character?._id?.toString() || 'unknown';
  const hourBranch = celestial?.layers?.hour?.branch || '子';

  // 强共振触发
  if (resonance.score > 0.8 && resonance.level === 'strong') {
    const validTypes = ['combat', 'major', 'cultivation'];
    if ((encounter.impactScore || 0) <= 0.6) {
      return { ...nullResult, description: '事件影响力不足，强共振未触发变爻' };
    }
    if (!validTypes.includes(encounter.type)) {
      return { ...nullResult, description: '事件类型不匹配强共振触发条件' };
    }

    const triggerProbability = calculateTriggerProbability(0.60, bondStrength, 'star_resonance');
    const roll = deterministicRoll(characterId, hourBranch);

    if (roll >= triggerProbability) {
      return {
        ...nullResult,
        description: `强共振检定未通过（roll=${roll.toFixed(3)} >= threshold=${triggerProbability.toFixed(3)}）`,
        rollResult: roll,
        rollThreshold: triggerProbability
      };
    }

    const affectedYao = selectAffectedYao(characterId, 'star_resonance', hourBranch);
    const starName = character?.congenital?.objectAnchors?.celestial?.star?.name || '命星';
    return {
      trigger: true,
      type: 'star_resonance',
      description: `${character?.name || '角色'}的命星${starName}与当前天象产生强共振，${affectedYao.bodyCoordinate}处爻位震动，星光照彻经脉，此为命定之变。`,
      affectedYao: affectedYao,
      effect: {
        impactScoreBoost: 0.90 - (encounter.impactScore || 0),
        impactScoreTarget: 0.90,
        isCoreMoment: true,
        specialEffect: null,
        specialEffectDuration: 0
      },
      rollResult: roll,
      rollThreshold: triggerProbability
    };
  }

  // 压制触发
  if (resonance.score < -0.5 && resonance.level === 'suppressed') {
    const validTypes = ['crisis', 'combat', 'major'];
    if ((encounter.impactScore || 0) <= 0.5) {
      return { ...nullResult, description: '事件影响力不足，压制未触发变爻' };
    }
    if (!validTypes.includes(encounter.type)) {
      return { ...nullResult, description: '事件类型不匹配压制触发条件' };
    }

    const triggerProbability = calculateTriggerProbability(0.50, bondStrength, 'star_suppressed');
    const roll = deterministicRoll(characterId, hourBranch);

    if (roll >= triggerProbability) {
      return {
        ...nullResult,
        description: `压制检定未通过（roll=${roll.toFixed(3)} >= threshold=${triggerProbability.toFixed(3)}）`,
        rollResult: roll,
        rollThreshold: triggerProbability
      };
    }

    const affectedYao = selectAffectedYao(characterId, 'star_suppressed', hourBranch);
    const starName = character?.congenital?.objectAnchors?.celestial?.star?.name || '命星';
    return {
      trigger: true,
      type: 'star_suppressed',
      description: `${character?.name || '角色'}的命星${starName}遭天象压制，${affectedYao.bodyCoordinate}处爻位逆乱，星光黯淡如风中残烛，此为大凶之兆。`,
      affectedYao: affectedYao,
      effect: {
        impactScoreBoost: 0,
        impactScoreTarget: encounter.impactScore || 0,
        isCoreMoment: false,
        specialEffect: 'weaken',
        specialEffectDuration: 3
      },
      rollResult: roll,
      rollThreshold: triggerProbability
    };
  }

  // 弱共振触发
  if (resonance.score > 0 && resonance.level === 'weak' && (encounter.impactScore || 0) > 0.7) {
    const triggerProbability = calculateTriggerProbability(0.15, bondStrength, 'weak_resonance');
    const roll = deterministicRoll(characterId, hourBranch);

    if (roll < triggerProbability) {
      const affectedYao = selectAffectedYao(characterId, 'weak_resonance', hourBranch);
      const starName = character?.congenital?.objectAnchors?.celestial?.star?.name || '命星';
      return {
        trigger: true,
        type: 'star_resonance',
        description: `${character?.name || '角色'}的命星${starName}与天象微有共鸣，${affectedYao.bodyCoordinate}处隐隐发热，似有天机将露未露。`,
        affectedYao: affectedYao,
        effect: {
          impactScoreBoost: 0.75 - (encounter.impactScore || 0),
          impactScoreTarget: 0.75,
          isCoreMoment: false,
          specialEffect: null,
          specialEffectDuration: 0
        },
        rollResult: roll,
        rollThreshold: triggerProbability
      };
    }
  }

  return { ...nullResult, description: '未满足任何变爻触发条件' };
}

/**
 * 特殊效果描述映射
 * @pure
 */
function getSpecialEffectDescription(effectName) {
  const descriptions = {
    'weaken': '命星遭天象压制，星光黯淡，角色全属性下降 15%，持续数时辰',
    'brighten': '命星得天象加持，星光璀璨，角色全属性上升 10%，持续数时辰',
    'confuse': '命星与天象相冲，星轨紊乱，角色判断偶有失误',
    'shield': '命星形成护体星罡，自动抵消一次致命伤害'
  };
  return descriptions[effectName] || `未知效果: ${effectName}`;
}

/**
 * 构建 star_resonance 珠子
 * @pure
 */
function buildStarResonanceBead({
  character,
  characterId,
  currentCelestial,
  starResonance,
  starTrigger,
  condensedExperience,
  modifiedEncounter,
  recordedExperience
}) {
  const celestial = character?.congenital?.objectAnchors?.celestial;
  const now = new Date();

  return {
    eventType: 'star_resonance',
    layer: 1,
    layerType: currentCelestial?.layers?.hour ? 'hour' : 'day',
    ownerType: 'character',
    ownerId: characterId,
    narrativeDensity: 'flesh',
    characterAnchor: {
      characterId: characterId,
      characterName: character?.name || '无名',
      hexagram: normalizeCharacterData(character)?.congenital?.hexagram || null,
      // ★#34：星象珠锚补观法（D5 派生；历史珠不动）
      observationProtocol: withDerivedObservationProtocol(normalizeCharacterData(character) || {})?.observationProtocol || undefined,
      starName: celestial?.star?.name || '未知命星'
    },
    celestial: {
      compositeHex: currentCelestial?.composite?.hexagram || '未知',
      resonanceScore: starResonance?.score || 0,
      resonanceLevel: starResonance?.level || 'neutral'
    },
    yaoAnchor: {
      position: starTrigger?.affectedYao?.position || condensedExperience?.yaoPosition || 1,
      bodyCoordinate: starTrigger?.affectedYao?.bodyCoordinate || '未知',
      preManifest: condensedExperience?.preManifest || '',
      postManifest: condensedExperience?.postManifest || '',
      shiftDirection: condensedExperience?.shiftDirection || 'stable',
      linkedExperienceId: recordedExperience?._id || recordedExperience?.entryId || null
    },
    experienceMeta: {
      impactScore: modifiedEncounter?.impactScore || 0,
      isCoreMoment: starTrigger?.effect?.isCoreMoment || false,
      isManual: false,
      triggerType: starTrigger?.type || 'unknown',
      triggerDescription: starTrigger?.description || '',
      specialEffect: starTrigger?.effect?.specialEffect ? {
        name: starTrigger.effect.specialEffect,
        duration: starTrigger.effect.specialEffectDuration || 0,
        description: getSpecialEffectDescription(starTrigger.effect.specialEffect)
      } : null
    },
    resonanceBreakdown: starResonance?.breakdown || {},
    createdAt: now,
    gameTimestamp: now
  };
}

// ═══════════════════════════════════════════
// v2.0 新增：核心推导函数
// ═══════════════════════════════════════════

/**
 * 将**辰位**（0~11）映射到十二时辰索引（0~11）——★TD-CALIBER C-2（HOURCHEN·2026-09-13 雷定音）
 *
 * ── 改前（病灶·判例⑳ 变异靶 M2 的原形）─────────────────────────────────────
 *   `if (hour === 23 || hour === 0) return 0; return Math.floor((hour + 1) / 2);`
 *   = **24 小时制 → 支** 的转换器；而**两个调用点喂进来的都是辰位 0..11**
 *   （`deriveDailyHexagram` 的 `hour` 来自 `birthTime.hour` / `gameTime.hour`，两者**都是辰**）
 *   ⇒ **二次换算**：辰 2 被算成 1、辰 7 被算成 4 …… 且 `floor((h+1)/2)` 在 h≤11 时**最大只到 6**
 *   ⇒ `HOUR_QI_TABLE[7..11]`（未/申/酉/戌/亥）成了**永不可达的死代码**。
 *
 * ── 改后（辰位直取）───────────────────────────────────────────────────────
 *   `hour` 已是辰位 ⇒ **下标即真值**（与 `HOUR_QI_TABLE` 同一坐标）。
 *   ★两处调用点（本文件 `deriveDailyHexagram` / `deriveWuxingStrength`）与本函数**必须同改**
 *     （判例㉑ 单入口）——本函数收口转换，调用点不再各自折辰。
 *   ★`normalizeInput` 已把入参夹在 `0..11`（原 :807）⇒ 此处 `% 12` 只是防御性规整。
 * @pure
 * @param {number} hour - 辰位 0..11
 * @returns {number} 十二时辰索引 0..11
 */
function hourToBranchIndex(hour) {
  return ((Math.floor(hour) % 12) + 12) % 12;
}

/**
 * 推导日卦：三源加权合成（季节40% + 月相35% + 时辰25%）
 * @pure
 * @param {string|Object} dateInput - ISO字符串或皇极历对象 {year,month,day,hour?}
 */
function deriveDailyHexagram(dateInput) {
  const d = normalizeInput(dateInput);
  if (d === INVALID) {
    const kunDetail = buildTrigramDetail('坤');
    return {
      hexagramName: '坤为地',
      trigramPair: { upper: { ...kunDetail }, lower: { ...kunDetail } },
      element: '土',
      qiField: { dominant: '平', keywords: [], description: '输入异常，返回默认值' },
      derivationMethod: 'default_fallback'
    };
  }

  const { month, day, hour } = d;

  // 阶段一：三卦查表
  const seasonEntry = findSeasonEntry(month);
  const moonEntry = findMoonPhaseEntry(day);

  const hasHour = hour !== undefined;
  // ★TD-CALIBER C-2（HOURCHEN）：`hour` 是**辰位 0..11** ⇒ 经 `hourToBranchIndex` **直取**（该函数已改口径）。
  //   改前此处同样写 `hourToBranchIndex(hour)`，但函数是 24h→支 ⇒ **二次换算**（支序 12 辰错 10）。
  //   ★调用点与转换器**同批同改**（判例㉑）；不得在本处各自折辰（单入口）。
  const hourIdx = hasHour ? hourToBranchIndex(hour) : null;

  const seasonHex = seasonEntry ? seasonEntry.hex : '坤';
  const moonHex = moonEntry ? moonEntry.hex : '坤';
  const hourHex = hasHour && HOUR_QI_TABLE[hourIdx] ? HOUR_QI_TABLE[hourIdx].hex : null;

  // 阶段二：线位级加权投票
  const seasonBits = getHexagramLineBits(seasonHex);
  const moonBits = getHexagramLineBits(moonHex);
  const hourBits = hasHour ? getHexagramLineBits(hourHex) : null;

  const finalLines = new Array(6);
  if (hasHour) {
    for (let pos = 0; pos < 6; pos++) {
      const yangScore = seasonBits[pos] * 0.40 + moonBits[pos] * 0.35 + hourBits[pos] * 0.25;
      finalLines[pos] = yangScore >= 0.50 ? 1 : 0;
    }
  } else {
    const sWeight = 0.40 / 0.75;
    const mWeight = 0.35 / 0.75;
    for (let pos = 0; pos < 6; pos++) {
      const yangScore = seasonBits[pos] * sWeight + moonBits[pos] * mWeight;
      finalLines[pos] = yangScore >= 0.50 ? 1 : 0;
    }
  }

  // 阶段三：六线 → 上卦 + 下卦 → 六十四卦查表
  const lowerBits = finalLines.slice(0, 3);
  const upperBits = finalLines.slice(3, 6);

  const lowerIdx = bitsToTrigramIndex(lowerBits);
  const upperIdx = bitsToTrigramIndex(upperBits);

  const upperTrigram = TRIGRAM_NAMES[upperIdx];
  const lowerTrigram = TRIGRAM_NAMES[lowerIdx];
  const hexName = HEXAGRAM_64[upperIdx][lowerIdx];

  // 阶段四：主元素与别名
  const hexInfo = HEXAGRAM_64_INFO[hexName] || { alias: hexName, element: '土' };

  // qiField 合成
  const hourEntry = hasHour ? HOUR_QI_TABLE[hourIdx] : null;
  const qiField = {
    dominant: hourEntry ? hourEntry.qi : '阴阳平衡',
    keywords: seasonEntry ? [...seasonEntry.keywords].slice(0, 3) : [],
    description: seasonEntry ? seasonEntry.imagery : ''
  };

  // derivationMethod
  const derivationMethod = hasHour
    ? 'weighted_trigram_blend(season=0.4,moon=0.35,hour=0.25)'
    : 'weighted_trigram_blend(season=0.4,moon=0.35,hour=0.0)';

  return {
    hexagramName: hexInfo.alias,
    trigramPair: {
      upper: buildTrigramDetail(upperTrigram),
      lower: buildTrigramDetail(lowerTrigram)
    },
    element: hexInfo.element,
    qiField,
    derivationMethod
  };
}

/**
 * 推导元素强弱度：月令60% + 日辰25% + 时辰15%
 *
 * ★TD-CALIBER C-2（HOURCHEN）·**内部 hour 读法核对**（令 §2.3 第 6 行·2026-09-13 勘误后口径）：
 *   - **本函数有真实调用方·不是死代码**（施工令原文"零调用方"已作废）：`git grep -n deriveWuxingStrength`
 *     于 `HEAD` 命中 **4 处** = 定义（`deriveWuxingStrength`·HEAD 原 :1522·本批后原 :1553）/ 导出（module.exports 条目·HEAD 原 :1614·
 *     本批后原 :1646）/ 调用 yaoProfileBuilder `deriveWuxingStrength`（原 :428）/ 日志 yaoProfileBuilder `deriveWuxingStrength 失败` warn（原 :431）。
 *     ★本批**保留函数与调用点一字未动**。
 *   - **内部确实按 24h 读 hour**（改前 `hourIdx = hourToBranchIndex(d.hour)`·原 :1541，而该转换器是
 *     `Math.floor((hour+1)/2)` 的 24h→支 形态；`normalizeInput` 又放到 `hour<=23`）⇒ **属 §2.3-4 同族**
 *     ⇒ 已**同批按辰位口径修正**：转换器 `hourToBranchIndex` 改辰位直取（原 :1421）+ 入参夹 `0..11`（`normalizeInput`·原 :807）
 *     ⇒ 本函数一旦收到 `hour`（辰位），取到的是 `HOUR_QI_TABLE[hour]` 的**正确**五行。
 *   - **诚实标注**：唯一活调用点传的 `dateInput` **只含 year/month/day**（yaoProfileBuilder `dateInput` 对象·原 :418-422）
 *     ⇒ 当前 `hasHour` 恒 false，本函数的**时辰 15% 权分支暂不被执行**（**这是调用面的现状描述，不是
 *     "死代码"判定**；补上 hour 即生效，故必须与 `hourToBranchIndex`（原 :1421）同口径）。
 * @pure
 * @param {string|Object} dateInput - ISO字符串或皇极历对象（`hour` 若给 = **辰位 0..11**）
 * @param {string} targetElement - 目标元素：金/木/水/火/土
 */
function deriveWuxingStrength(dateInput, targetElement) {
  const validElements = new Set(['金', '木', '水', '火', '土']);

  // 非法元素 → 独立回退
  if (!validElements.has(targetElement)) {
    return {
      element: targetElement,
      strengthLevel: '休',
      strengthScore: 0.50,
      factors: []
    };
  }

  const d = normalizeInput(dateInput);
  const isInvalidDate = d === INVALID;
  const month = isInvalidDate ? null : d.month;
  const day = isInvalidDate ? null : d.day;
  const year = isInvalidDate ? null : d.year;
  const hasHour = isInvalidDate ? false : d.hour !== undefined;
  // ★TD-CALIBER C-2（HOURCHEN）：与 `deriveDailyHexagram` 同源同口径（`hour` = 辰位 0..11 ⇒ 直取）。
  const hourIdx = hasHour ? hourToBranchIndex(d.hour) : null;

  // 三基准元素
  let seasonElement, dayElement, hourElement;
  if (!isInvalidDate) {
    seasonElement = MONTH_TO_BRANCH_TABLE[month - 1]?.element;
    dayElement = deriveDayBranchElement(day, month, year);
    hourElement = hasHour && HOUR_QI_TABLE[hourIdx] ? HOUR_QI_TABLE[hourIdx].element : null;
  }

  // 构建因素列表
  const factors = [];
  let totalWeight = 0;
  let weightedSum = 0;

  const addFactor = (name, baseElem, weight) => {
    if (!baseElem || !weight) return;
    const result = getElementRelationV2(targetElement, baseElem);
    const weightedValue = result.value * weight;
    factors.push({
      factor: name,
      impact: weightedValue,
      reason: `${name}${baseElem}，与目标${targetElement}关系为${result.relation}（${result.level}）`
    });
    weightedSum += weightedValue;
    totalWeight += weight;
  };

  if (!isInvalidDate) {
    if (hasHour) {
      // 三因素完整路径
      addFactor('月令', seasonElement, 0.60);
      addFactor('日辰', dayElement, 0.25);
      addFactor('时辰', hourElement, 0.15);
    } else {
      // 二源退化：权重重归一化
      addFactor('月令', seasonElement, 0.60 / 0.85);
      addFactor('日辰', dayElement, 0.25 / 0.85);
    }
  } else {
    // 非法日期降级：仅保留月令（即使 month 越界，用 month 对12取模回退）
    const fallbackMonth = (typeof dateInput === 'object' && dateInput !== null)
      ? (dateInput.month || 1)
      : 1;
    const safeMonth = ((fallbackMonth - 1) % 12 + 12) % 12 + 1;
    const fallbackSeasonElement = MONTH_TO_BRANCH_TABLE[safeMonth - 1]?.element;
    addFactor('月令', fallbackSeasonElement, 1.00);
  }

  const strengthScore = totalWeight > 0 ? Math.round((weightedSum / totalWeight) * 10000) / 10000 : 0.50;
  const clampedScore = Math.max(0, Math.min(1, strengthScore));
  const strengthLevel = scoreToLevel(clampedScore);

  return {
    element: targetElement,
    strengthLevel,
    strengthScore: clampedScore,
    factors
  };
}

// ═══════════════════════════════════════════
// 导出
// ═══════════════════════════════════════════
module.exports = {
  // 单层推导
  deriveYearHexagram,
  deriveMonthHexagram,
  deriveDayHexagram,
  deriveHourHexagram,

  // v2.0 新增：日卦推导与元素强弱度
  deriveDailyHexagram,
  deriveWuxingStrength,

  // 合成
  deriveCurrentCelestial,
  mergeHexagrams,
  deriveMomentHexagram,

  // 场景叠加
  applyCelestialToSixViews,

  // 描述生成
  generateCelestialDescription,
  deriveMomentImagery,

  // 命星共振（Agent-G）
  calculateStarResonance,
  checkStarYaoTrigger,
  buildStarResonanceBead,

  // 综合共振（Agent-G+H）
  calculateCompositeResonance,

  // 工具函数（供测试和外部调用）
  lookupHexagram,
  getElementRelation,
  getElementSeasonStrength,

  // v2.0 新增工具函数（供测试校验）
  normalizeInput,
  getLineBinary,
  getHexagramLineBits,
  deriveDayBranchElement,
  scoreToLevel,
  bitsToTrigramIndex,
  buildTrigramDetail,
  getElementRelationV2,
  hourToBranchIndex,

  // 常量导出（供测试校验）
  CONSTANTS: {
    HOUR_QI_TABLE,
    SEASON_HEXAGRAM_TABLE,
    MOON_PHASE_HEXAGRAM_TABLE,
    WEATHER_HEXAGRAM_TABLE,
    WEATHER_TRANSITION_MATRIX,
    HEXAGRAM_64,
    HEXAGRAM_64_INFO,
    FIVE_ELEMENTS,
    ELEMENT_GENERATES,
    OPPOSITE_TRIGRAM,
    COMPOSITE_WEIGHTS,
    DOU_HANDLE_TABLE,
    TRIGRAM_INDEX,
    // v2.0 新增常量
    MONTH_TO_BRANCH_TABLE,
    TRIGRAM_LINE_BITS,
    RELATION_TO_STRENGTH,
    BRANCH_TO_ELEMENT
  }
};
