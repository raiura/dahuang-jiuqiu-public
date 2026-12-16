/**
 * @file backend/models/faction.js
 * @description 势力（Faction）实体模型 —— TD-FACTION-P0（MASTER-20260819-FACTION 总纲雷定音）
 *
 * 哲学锚：水地比·亲附——势力者，亲附之象；壳子与核心的相合。
 * 势力是观外运转的结构性单元（壳子）：首领/成员/领土/卦象/态势的载体。
 *
 * 雷四定音落盘（CW-20260819-FACTION-DESIGN §二）：
 *   1. 势力本命卦：有——首领为主（hexagram=首领本命卦直取），成员聚合留 aggregationHint 接口
 *   2. 变爻粒度：快轨三源（首领变化/大势/竞争结盟）——本模型只铺底座（dynamics 字段）
 *   3. territory：可挂任意层级（nodes+root，地图层级树灵感；挂载逻辑/渲染后续深挖）
 *   4. 角色卡联动：势力必选或散修（factionRole='rogue'）；首领唯一由 factionLeaderService.ensureSingleLeader 维护
 *
 * 铁律：只增不删（legacy 兼容）；本模型只定义结构，首领校验逻辑在 services/factionLeaderService.js（单一入口）
 *
 * @module models/faction
 * @author 大荒九丘
 * @version 1.1.0（W-A 疆域类型化——TD-TERRITORY-WA-20260827）
 */

const mongoose = require('mongoose');

// ============================================================================
// 子 Schema
// ============================================================================

/**
 * 疆域挂载节点（TD-TERRITORY-WA-20260827·类型化启用——TERRITORY 讨论稿 Q1 定音）
 * authority 挂侧：写只走 territory.nodes（ Scene 侧 factionOwnershipCache 永为派生缓存可重建）
 */
const territoryNodeSchema = new mongoose.Schema({
  sceneId: { type: String, required: true },  // 挂载场景 sceneId（场景删除后由 syncTerritoryCache 悬挂自愈剪除）
  kind: { type: String, enum: ['scene', 'region'], default: 'scene' },  // 挂载层级（region 为地图层级树预留，W-A 不参与物化）
  note: { type: String, default: '' },        // 备注（如「东厢」「外门山道」）
  addedAt: { type: Date, default: Date.now }  // 挂载时刻
}, { _id: false });

/**
 * 势力谱系·称号节点（TD-FACTIONREL-RANK·MASTER-RELATIONNET §1.3·身份层核心）
 * 称号 = 势力作用域下的谱系节点（非孤立称谓）——宗内唯一名·同名称号跨势力不冲突（factionId 作用域）
 * ★尊卑序 = **数组顺序**（memberRoles[0] 最尊·末位最卑）——零固定 enum·零数值·势力自定义
 *   （雷 2026-09-10 修正：固定 enum leader/elder/core_disciple/member 装不下各势力谱系
 *    如轩辕神朝天帝/太子/长公主·落星剑宗太上长老/峰主/真传 → 错位码进 Prompt 反误导 AI；
 *    AI 从称号名即懂尊卑（§1.3）·无需固定码。既有 Character.core.rank 属工程既有·本幕零触碰）
 * 该结构化：factionId(作用域)+name；描述该描述化：meaning/ordinal/scopeNote
 */
const memberRoleSchema = new mongoose.Schema({
  name: { type: String, required: true },        // 称号名（宗主/长老/内门弟子/外门弟子·宗内唯一）
  meaning: { type: String, default: '' },        // 特殊意义/语义描述（太上长老=隐居但威信大）
  ordinal: { type: String, default: '' },        // 任次（第几任宗主·可选）
  scopeNote: { type: String, default: '' },      // 前缀修饰（可选·"合欢宗"作用域前缀）
  color: { type: String, default: '' }           // 称号色（可选·前端展示）
}, { _id: false });

/**
 * 结构化领土（挂任意层级——地图层级树 parentRef 灵感；挂载/渲染后续批次深挖）
 */
const territorySchema = new mongoose.Schema({
  nodes: { type: [territoryNodeSchema], default: [] },  // 辖境挂载集（authority 挂侧）
  root: { type: String, default: '' }                   // 根=总坛 sceneId（headquarters 天然对位；syncTerritoryCache 空时自动对位）
}, { _id: false });

/**
 * 态势字段（变爻聚合落点——快轨三源：首领变化/大势/竞争结盟；引擎批次推演 trend）
 */
const dynamicsSchema = new mongoose.Schema({
  trend: { type: String, enum: ['rising', 'stable', 'declining'], default: 'stable' },  // 兴/稳/衰
  lastShiftAt: { type: Date, default: null },   // 最近一次态势变化（游戏内时间语义由写入方负责，对齐 GW-015）
  shiftReason: { type: String, default: '' },   // leader_change / leader_move / leader_removed / 大势 / 竞争 / 结盟
  gameTime: { type: mongoose.Schema.Types.Mixed, default: null }  // TD-FACTION-P3：游戏内时间快照 {year,month,day,hour,...}（GW-015 演化以游戏时间为基准；additive 只增不改语义）
}, { _id: false });

/**
 * 聚合公式接口（首领为主，成员为辅预留）
 */
const aggregationHintSchema = new mongoose.Schema({
  mode: { type: String, default: 'leader' }     // 'leader' 直取 | 'weighted' 成员加权（预留）
}, { _id: false });

// ============================================================================
// 主 Schema
// ============================================================================

const factionSchema = new mongoose.Schema({
  gameId: { type: String, required: true, index: true },
  name: { type: String, required: true },        // 势力名（gameId 内唯一，见复合索引）
  desc: { type: String, default: '' },           // 描述
  leaderId: { type: mongoose.Schema.Types.Mixed, default: null },   // 首领（角色 _id，char_ 前缀字符串）——唯一性由 ensureSingleLeader 维护
  memberIds: { type: [mongoose.Schema.Types.Mixed], default: [] },  // 成员（角色 _id，双向同步）
  headquarters: { type: String, default: '' },   // 总坛/据点（场景 sceneId 引用）
  factionType: { type: String, default: '' },    // 类型：国家/宗门/城市/帮派（对齐 chronicle factionAnchor.factionType 自由文本）
  color: { type: String, default: '' },          // 势力自定义色（#rrggbb 六位 hex；''=未自定义→前端散列兜底。HJVP2.1 X2 W-C-1.5·写口校验见 routes/factions.js；物化面=Scene.factionOwnershipCache.factionColor（territoryService.syncTerritoryCache 单写口扩列））
  hexagram: { type: String, default: '' },       // 势力本命卦 = 首领本命卦（可空：首领未定时「待定」）
  territory: { type: territorySchema, default: () => ({}) },
  dynamics: { type: dynamicsSchema, default: () => ({}) },
  aggregationHint: { type: aggregationHintSchema, default: () => ({}) },
  memberRoles: { type: [memberRoleSchema], default: [] },  // 势力谱系·称号（TD-FACTIONREL-RANK·宗主/长老/内门/外门·势力作用域·**数组顺序=尊卑序**·用名非ID）
  // 兼容存照：旧 memberRoles 曾为 Mixed {}（副首领/长老/客卿·行政预留）——无存量写入（实测 undefined）·本批升级为数组·只增不删
  // TD-20260908-FACTIONREL（势力关系层·开放多维标签·FS 定音·只增不删）——势力≠敌友三态·支配/归属/庇护/敌对/独立/职能契约等
  relationalFlags: [{
    targetFactionId: String,        // 关系对方势力 _id（用名非ID呈现·同关系标签铁律）
    relationType: String,           // 开放标签：支配/归属/庇护/敌对/独立/结盟/附庸/职能[收税,法律]...
    strength: { type: Number, min: 0, max: 1, default: 0 },  // 强度(可选·制约深浅)
    constraints: [String],          // 制约方/条件（如"碍于[轩辕神朝]"）
    since: { type: Date, default: null },
    origin: { type: String, enum: ['condensed', 'manual', ''], default: '' }  // 从经历凝练 or 人工补
  }],
  // TD-FACTIONREL-A（雷 2026-09-17 定音）：散修=无中心势力·世界大势的观众席——
  // 实体化作关系对端锚点（leaderId=null·memberIds/memberRoles/territory 恒空·观众席没有座次）；
  // 凝练方向正则：旗只落势力侧，散修侧不落反向旗（factionRelCondenseService ④ 散修正则）
  isRogueCollective: { type: Boolean, default: false },
  // TD-FACTIONREL-TL1（雷 2026-09-17 定音：「要——有了定位，才知道这个势力在游戏历法时空中的位置」）：
  // 立宗时刻（八维 spacetime·year 允绝对年序用法·口径同 mingPan.birthTime）——势力潜龙珠框架珠起点（TIER3QIANLONG Q-4）。
  // 可空：空 = 零框架珠（合法终态·类比「未排盘零珠」·探针 潜龙-势力-无锚）。
  foundingTime: { type: mongoose.Schema.Types.Mixed, default: null },
  meta: { type: mongoose.Schema.Types.Mixed, default: {} }
}, { timestamps: true });

// 复合索引：游戏内势力名唯一
factionSchema.index({ gameId: 1, name: 1 }, { unique: true });
factionSchema.index({ gameId: 1, leaderId: 1 });

module.exports = mongoose.model('Faction', factionSchema);
