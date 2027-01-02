const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');
const crypto = require('crypto');
const models = require('../models');
const coreMomentDetector = require('./coreMomentDetector');
const scenePath = require('../utils/scenePath');
const nayiaEngine = require('./nayiaEngine');
const YaoProfileBuilder = require('./yaoProfileBuilder');
// ★TD-20261115-WORLDCOND-FIX 件④：日级 Range 进位用权威历法常量（禁自写 30/12——
//   判例：权威表不复制·condenserQueue.js:6-9 同口径；config 叶·无环）
const { TIME_HIERARCHY } = require('../config/time-hierarchy');

// ⚠️ 遗留探针（2026-09-15 标注·**暂留未删**）：每步向 http://127.0.0.1:7777/event POST 调试事件，
// 源自「对话卡顿未同步」排查会话；该调试服务器不会在生产/测试环境拉起 ⇒ 恒 ERR_CONNECTION_REFUSED。
// 前端同族探针已于 2026-09-15 整族移除（public/js/main-window/dialogue-service.js，含 8 处调用点）；
// 后端三处（本文件 / services/dialogueService.js / services/chronicleService.js）暂留待批，
// 处置建议见 docs/运志/TRACK-20260915-DEBT-SWEEP_单独开批建议.md §四。
// #region debug-point helper
const __dbgReport = (hypothesisId, location, msg, data) => {
  try {
    const http = require('http');
    const url = new URL('http://127.0.0.1:7777/event');
    const body = JSON.stringify({ sessionId: 'dialogue-hang-unsynced', runId: 'pre', hypothesisId, location, msg: `[DEBUG] ${msg}`, data, ts: Date.now() });
    const req = http.request({ hostname: url.hostname, port: url.port, path: url.pathname, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, () => {});
    req.on('error', () => {});
    req.write(body);
    req.end();
  } catch (e) {}
};
// #endregion

// Phase A 新增：凝练调度器（懒加载避免循环依赖）
let CondensationScheduler = null;
function getCondensationScheduler() {
  if (!CondensationScheduler) {
    try {
      CondensationScheduler = require('./condensationScheduler');
    } catch (e) {
      Logger.warn('[ChronicleService] CondensationScheduler 未加载，降级到直接入队');
      return null;
    }
  }
  return CondensationScheduler;
}

// P0-A3：队列只在 fallback 调用期解析，切断 chronicle → queue → engine → object → chronicle 的 eager 环。
let CondenserQueue = null;
function getCondenserQueue() {
  if (!CondenserQueue) {
    try {
      CondenserQueue = require('./condenserQueue');
    } catch (e) {
      Logger.warn('[ChronicleService] CondenserQueue 未加载: ' + (e?.message || e));
      return null;
    }
  }
  return CondenserQueue;
}

/**
 * ★★`provenance.kind` 注册表（判10·会典 91 §3.3）——★**不设 enum**（自由字符串 + 本表校验）：
 *   `source` 已因"新写口忘补 enum"复发四次（`qianlong_framework/api` → `first_meeting` → `renown_auto`）
 *   ⇒ ★同一坑不许踩第五次（判10 枚举纪律）。体例照 `PLACE_GATES`（`placeFactsService.js`）与
 *   `RENOWN_AUTO_RULES`（`playerRenownService.js`）：**加一条不改主流程**。
 */
const PROVENANCE_KINDS = [
  { id: 'scene',         label: '场景（该格描述/氛围/地名）' },
  { id: 'worldbook',     label: '世界书条目' },
  { id: 'characterBead', label: '她自己的珠（记忆/来路）' },
  { id: 'dialogue',      label: '本轮对话（玩家输入 + AI 输出）' },
  { id: 'faction',       label: '势力（归属/态势）' },
  { id: 'world',         label: '天下大势 / 世界事件' },
  { id: 'generated',     label: '无源生成（本颗内容为模型产出）' },
  // ★留白：新增 kind 在此追加（★本行注释位由单测源码钉钉住，勿删）
];
/** `kind` 的**前缀形态**（`rule:<id>`）——规则名可扩展·不进注册表逐条登记 */
const PROVENANCE_KIND_PREFIXES = ['rule:'];

/**
 * ChronicleService 统一写入入口
 * 职责：
 * - 所有叙事珠子统一写入入口
 * - 自动检测高光时刻
 * - 触发异步凝练
 * - 提供查询接口
 */
class ChronicleService {
  /**
   * 皇极经世书层级辅助函数：获取层级
   */
  static getLayer(layerOrType) {
    // ★TD-20261001-D8SWEEP：原为 `typeof layerOrType === undefined` —— `typeof` **返字符串**，
    //   而 `'string' === undefined` **恒假** ⇒ 该半句恒不成立（判据面缺陷·判例 ④-41 同型同批扫）。
    if (typeof layerOrType === 'undefined' || layerOrType === null) return null;
    if (typeof layerOrType === 'string') {
      return models.ChronicleV2.LAYER_TYPES[layerOrType];
    }
    return layerOrType;
  }

  /**
   * 皇极经世书层级辅助函数：获取层级类型
   */
  static getLayerType(layerOrType) {
    // ★TD-20261001-D8SWEEP：同型同批扫（判例 ④-41）——原 `typeof layerOrType === undefined` 恒假。
    if (typeof layerOrType === 'undefined' || layerOrType === null) return null;
    if (typeof layerOrType === 'number') {
      // ★D-8 义①（2026-09-30 已批）：随模型静态表改名（原 `ChronicleV2.LAYER_NAMES`）——
      //   取值一字未变（该表 = 权威派生表 `LAYER_TYPE_BY_NUM` 本身）。
      return models.ChronicleV2.LAYER_TYPE_BY_NUM[layerOrType];
    }
    return layerOrType;
  }

  /**
   * TD-P8C · DEBT-20 方案 A（2026-07-28 雷定音）：感官快照模板
   * 从 NPC 观法参数生成一句五感简描，注入 rawText【感官】段（零 AI 成本）。
   * 观法参数已有感官优先级/热漏/冷壳/节律——模板生成有区分度的五感简描。
   * @param {Object|null} observationProtocol - characterAnchor.observationProtocol
   * @returns {String} 「那一瞬：...」或空串
   */
  static _generateSensorySnapshot(observationProtocol) {
    if (!observationProtocol) return '';
    const op = observationProtocol;
    const senses = (op.senses || []).slice(0, 2).join('、');
    const heat = op.heatLeak?.point || '';
    const cold = op.coldShell?.point || '';
    const rhythm = op.narrativeRhythm || '';

    const parts = [];
    if (senses) parts.push(`${senses}最敏`);
    if (heat) parts.push(`${heat}处微动`);
    if (cold) parts.push(`${cold}处微凉`);
    if (rhythm) parts.push(`节律如${rhythm}`);

    return parts.length ? `那一瞬：${parts.join('，')}。` : '';
  }

  /**
   * 构建珠子文档（不写入数据库）
   * @param {Object} data - 珠子数据
   * @returns {Object} bead 文档对象
   * @private
   */
  /**
   * ★provenance 漏斗（判10）：**只放行注册表内的 kind**（+ `rule:<id>` 前缀）；未登记的 kind
   * ★**保留但出声**（`probe`）——"降级可·静默不可"（照 `placeFactsService` 通路先例）。
   * @private
   */
  static _normalizeProvenance(prov) {
    if (!prov || typeof prov !== 'object') return undefined;
    const known = new Set(PROVENANCE_KINDS.map((k) => k.id));
    const kinds = [];
    for (const raw of (Array.isArray(prov.kinds) ? prov.kinds : [])) {
      const k = String(raw || '').trim();
      if (!k) continue;
      if (known.has(k) || PROVENANCE_KIND_PREFIXES.some((p) => k.startsWith(p))) { kinds.push(k); continue; }
      // ★经模块对象调用（**不在加载期解构**）⇒ 测试可 `jest.spyOn(probeLogger,'probe')` 真的拦到（判例：解构后 spy 拦不住）
      try { require('../utils/probeLogger').probe('provenance-未登记kind', `kind=${k}`); } catch (_) { /* 埋点静默 */ }
      kinds.push(k);   // ★仍保留（不吞数据）；注册表是"校验/提示"不是"白名单删键"
    }
    const refs = (Array.isArray(prov.refs) ? prov.refs : [])
      .filter((r) => r && (r.kind || r.id))
      .map((r) => ({ kind: String(r.kind || ''), id: String(r.id || ''), mode: String(r.mode || '') }));
    const scenes = (Array.isArray(prov.scenes) ? prov.scenes : []).map((s) => String(s || '')).filter(Boolean);
    const out = { kinds, refs, scenes, digest: String(prov.digest || ''), at: prov.at ? new Date(prov.at) : null };
    // ★"有口·无内容"辨认：digest 空且 refs 空 ⇒ 本键无追溯价值（宁可不写，免造假象）
    if (!out.digest && !out.refs.length && !out.kinds.length) return undefined;
    return out;
  }

  static _buildBead(data) {
    // 解析层级：支持传入字符串或数字层级
    let layer = data.layer;
    let layerType = data.layerType;
    // ★★TD-20261001-D8SWEEP（判据面缺陷·判例 ④-41 同型四处同批扫）：
    //   原两句为 `typeof x !== undefined` —— `typeof` **返字符串**，`'string' !== undefined` **恒真**
    //   ⇒ 第一支**恒真** ⇒ `layer` 永远"由 `layerType` 反查"，**显式传入的数字层号被吞掉**
    //   （`_buildBead({ layer: 5 })` 改前得 `layer=undefined` ⇒ 改由 schema `default:1` 兜底 ⇒ 层号**静默丢失**）。
    //   ★改法 = 只把恒真的那半句改掉（**判据面**）；★第二支的**取值域**同时收窄到 `typeof === 'number'`
    //     ——因为 `layer` 是 `Number + enum[0..8] + required`（`models/chronicle-v2.js:67-73`），
    //     若把 `'era'` 这样的**层名字符串**当层号放下去 ⇒ Mongoose CastError（**改后才会出现的失败面**）；
    //     收窄后 `{layer:'era'}`（未给 layerType）的**净结果与改前逐字相同**（1/'hour'·见回执 §五 矩阵 I 行）。
    if (typeof data.layerType !== 'undefined' && data.layerType !== null) {
      layerType = data.layerType;
      layer = this.getLayer(layerType);
    } else if (typeof data.layer === 'number') {
      layer = data.layer;
      layerType = this.getLayerType(layer);
    } else {
      layer = 1; // 默认：辰 L1
      layerType = 'hour';
    }

    const bead = {
      entryId: data.entryId || `chnv2_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
      gameId: data.gameId,
      saveId: data.saveId,
      layer: layer,
      layerType: layerType,
      spacetime: data.spacetime,
      ownerType: data.ownerType,
      ownerId: data.ownerId,
      narrativeDensity: data.narrativeDensity || 'flesh',
      summary: data.summary,
      flesh: data.flesh || data.detail || null,
      aura: data.aura || null,
      eventType: data.eventType || data.type || 'STATE_CHANGE',
      hooks: data.hooks || [],
      relationshipDelta: data.relationshipDelta || [],
      locations: data.locations || [],
      source: data.source || 'system',
      authorLocked: data.authorLocked || false,

      // === 透传：观法升维字段（Phase 2 新增）===
      schemaVersion: data.schemaVersion || 2,
      characterAnchor: data.characterAnchor || undefined,
      yaoAnchor: data.yaoAnchor || undefined,
      encounter: data.encounter || undefined,
      yaoChange: data.yaoChange || undefined,
      // === 潜龙珠透传（TD-QIANLONG-A V3·2026-08-31·照 `透传：观法升维字段` 块先形·原 :136-139·今 :139-144）===
      qianlong: data.qianlong || undefined,
      ageTag: data.ageTag || undefined,
      targetCharIds: data.targetCharIds || undefined,
      // ★2027-01-02：schema 已有 relationLabel/relationMeta（chronicle-v2.js:267），补 _buildBead 白名单透传（原漏 ⇒ record 静默丢弃）
      relationLabel: data.relationLabel !== undefined ? data.relationLabel : undefined,
      relationMeta: data.relationMeta !== undefined ? data.relationMeta : undefined,
      materializedFrom: data.materializedFrom || undefined,   // TD-B2·B2-03：物化溯源锚（丙案·档内副本→模板 entryId）
      // ★TD-20260927-RENOWN（N-2·§四-丙 **第 7 段**）：作者钦定「此事必传」白名单透传——
      //   ★缺本段 ⇒ 路由传了也被**静默丢弃**（判例㉒ 形态：HTTP 200 + 珠照落 + 标记不在）。
      //   ★写法 `!== undefined ? … : undefined`（而非 `|| undefined`）：`renown:false` 是**有意义的值**
      //     （PUT 取消勾选），不能塌成 undefined 后交给 schema default 兜底。
      renown: data.renown !== undefined ? data.renown : undefined,
      // ★TD-20260928-ACTORS（N-2d·§四-甲 **第 4 段**·写口链九段之第 4 段·★**共同漏斗**）：
      //   POST 建珠与「物化 / 同步补缺 / 刷骨架」三处**全部**经 `record` → 本白名单 ⇒
      //   ★缺本段 = 路由传了也**静默丢弃**，且另外三处白名单**补了也白补**（N-2「认错门」原址·P1 §四-A-1）。
      //   ★写法 `!== undefined ? … : undefined`（而非 `|| undefined`）：**空数组是合法的「清空」**，
      //     不能塌成 undefined 后交给 schema default 兜底（否则"取消全部涉及人物"永远落不了库）。
      eventActorIds: data.eventActorIds !== undefined ? data.eventActorIds : undefined,
      versionHistory: data.versionHistory || undefined,
      auraField: data.auraField || undefined,
      yaoProfile: data.yaoProfile || undefined,

      // === 透传：应物映照字段（Agent-O3 v1.0 新增）===
      objectAnchor: data.objectAnchor || undefined,
      factionAnchor: data.factionAnchor || undefined,
      // === ★SURGE-20260920-U1 场景锚透传（观测台 UX 追平批·雷定音 2026-09-20）===
      // 病灶：白名单漏 sceneAnchor（objectAnchor/factionAnchor 均有独缺此键）⇒ recordSceneEvent
      //   传了也被**静默丢弃**（`userId: data.userId || undefined` 透传行同款·原 :176）⇒ mongoose schema default 落空壳
      //   {sceneId:'',sceneName:'',depth:null} ⇒ 观测台深度/凝练节奏标签条件 falsy 永不显示
      //   （3516 档 14/14 场景珠全空壳实证）。详见 tests/scene-anchor-fill.test.js 头注。
      sceneAnchor: data.sceneAnchor || undefined,
      reflection: data.reflection || undefined,
      linkedExperienceId: data.linkedExperienceId || undefined,

      // === v1.0 新增：天象字段透传 ===
      celestial: data.celestial || undefined,

      // === 观法场域透传 ===
      observationField: data.observationField || undefined,

      // === FIX(方案A-P0): VRC 视觉渲染命令透传 ===
      vrc: data.vrc || undefined,

      // === Phase 4: 存储 userId 供后台凝练任务读取 AI 配置 ===
      userId: data.userId || undefined,

      // === Task-SCENE-01: 扩展元数据 ===
      metadata: data.metadata || undefined,

      // === ★TD-20260916-MOVEMENT-TRUST S1：请求级幂等键透传 ===
      // ★必须在白名单里显式透传——否则路由/引擎传了也会被**静默丢弃**（隐形丢字段）
      // ★★写法必须是**条件展开**而非 `|| undefined`：后者会让键**存在但值为 undefined**，
      //   而 mongoose 会把它物化成 `null` —— `{saveId, clientRequestId}` 的 **sparse 唯一索引
      //   不排除 null**（只排除"键缺失"）⇒ 两颗无 key 的珠互撞 E11000（实测抓获）。
      ...(data.clientRequestId ? { clientRequestId: data.clientRequestId } : {}),

      // === ★★provenance：本轮给了她什么（判10·2026-10-15 负责人批）===
      //   ★写法必须是**条件展开**（照上一行先例）：`|| undefined` 会让键**存在但值为 undefined**
      //     ⇒ mongoose 物化成 `null`（`clientRequestId` 同款踩过 E11000）。
      ...(data.provenance ? { provenance: this._normalizeProvenance(data.provenance) } : {}),

      // === Phase 4: NPC 移动元数据（行人有迹）===
      npcMovementMeta: data.npcMovementMeta || undefined,

      // === 工序五·雷动凝珠：玩家移动辰珠元数据 ===
      movementMeta: data.movementMeta || undefined,

      // === 工序五·雷动凝珠：珠子类型 ===
      beadType: (data.beadType !== undefined && data.beadType !== null) ? data.beadType : undefined,

      // === 千目凝珠 Phase 0：主观珠子透传（TD-P1）===
      subjective: data.subjective || undefined,

      // === 千目凝珠 Phase 3：客观版本 + 主观版本 Map 透传（TD-P3P0/P1，2026-08-10 雷定音）===
      // objective 权威来源=dialogueBeadService 共享珠(hour)+consolidationEngine 日珠(day)
      // subjectiveVersions Map key=characterId；既有 subjective 保留整珠专义（契约 R1 字段分离）
      objective: data.objective || undefined,
      subjectiveVersions: data.subjectiveVersions || undefined,

      // === Phase 1: beadManifest 初始化（如果调用方未传入）===
      beadManifest: data.beadManifest || {
        flesh: {
          rawText: (() => {
            try {
              // TD-P8C · DEBT-20：rawText 三段式【对话】【观法】【感官】
              // 【对话】基础文本
              const dialogueText = data.summary || data.flesh || '';
              // 【观法】观法信息摘要（玩家观法 + NPC观法），保证二次消费（凝练/召回/观测台）不丢失
              const extras = [];
              if (data.observationField && typeof data.observationField === 'object') {
                const field = data.observationField;
                const parts = [];
                const hexName = typeof field.playerHexagram === 'string' ? field.playerHexagram : field.playerHexagram?.name;
                if (hexName) parts.push(`命卦：${hexName}`);
                if (Array.isArray(field.dominantSenses) && field.dominantSenses.length) parts.push(`主感：${field.dominantSenses.join('、')}`);
                if (field.heatLeak?.point) parts.push(`热漏：${field.heatLeak.point}`);
                if (field.coldShell?.point) parts.push(`冷壳：${field.coldShell.point}`);
                if (field.narrativeRhythm) parts.push(`节律：${field.narrativeRhythm}`);
                // Phase D 对齐：保留 Service 输出的 sceneField / npcField 摘要
                if (field.sceneField?.atmosphere) parts.push(`场域：${field.sceneField.atmosphere}`);
                if (field.sceneField?.effectOnDescription) parts.push(`场效：${field.sceneField.effectOnDescription}`);
                if (field.npcField?.interaction) parts.push(`缘相：${field.npcField.interaction}`);
                if (field.npcField?.dialogueBias) parts.push(`偏向：${field.npcField.dialogueBias}`);
                if (parts.length) extras.push(`[玩家观法] ${parts.join('；')}`);
              }
              if (data.characterAnchor?.observationProtocol) {
                const op = data.characterAnchor.observationProtocol;
                const parts = [];
                if (op.language?.sentencePattern) parts.push(`句式：${op.language.sentencePattern}`);
                if (Array.isArray(op.senses) && op.senses.length) parts.push(`感官：${op.senses.join('、')}`);
                if (op.timeSense) parts.push(`时感：${op.timeSense}`);
                if (op.heatLeak?.point) parts.push(`热漏：${op.heatLeak.point}`);
                if (op.coldShell?.point) parts.push(`冷壳：${op.coldShell.point}`);
                if (op.narrativeRhythm) parts.push(`节律：${op.narrativeRhythm}`);
                if (parts.length) extras.push(`[NPC观法] ${parts.join('；')}`);
              }
              // 【感官】TD-P8C 方案 A 模板：从 NPC 观法参数生成一句五感简描（零 AI 成本）
              const sensorySnapshot = this._generateSensorySnapshot(data.characterAnchor?.observationProtocol);

              const sections = [];
              if (dialogueText) sections.push(`【对话】${dialogueText}`);
              if (extras.length) sections.push(`【观法】${extras.join('\n')}`);
              if (sensorySnapshot) sections.push(`【感官】${sensorySnapshot}`);
              // 三段皆空时兜底返回基础文本（保持与原降级行为一致）
              return sections.length ? sections.join('\n\n') : dialogueText;
            } catch (e) {
              Logger.warn('[ChronicleService] beadManifest rawText IIFE 失败，降级返回基础文本:', e.message);
              return data.summary || data.flesh || '';
            }
          })(),
          checksum: '',
          archivedAt: null,
          recallToken: '',
          layerStatus: 'hot'
        },
        form: {
          who: [], what: [], where: [], when: [], how: [],
          confidence: 0.0,
          extractorVersion: ''
        },
        aura: {
          hexagram: '',
          hostLine: -1,
          guestLine: -1,
          yaoStates: [0, 0, 0, 0, 0, 0],
          changedHexagram: '',
          elementProfile: {},
          strengthProfile: {},
          summary: data.aura || ''
        },
        celestial: {
          dominantHexagram: data.celestial?.composite?.hexagram || '',
          dominantWeather: data.celestial?.layers?.day?.weather || '',
          snapshotCount: 0,
          hexagramDistribution: {},
          weatherDistribution: {}
        }
      },

      // === P1 群像锚定：多角色参与者透传 ===
      participants: Array.isArray(data.participants) ? data.participants : undefined,

      // === 场景发生地（事件发生的场景路径）===
      sceneId: data.sceneId || data.spacetime?.sceneId || ''
    };

    // 清理 undefined 字段（避免 Mongoose 存储空对象）
    // FIX: 补全所有透传字段，防止未定义的字段进入 Schema 导致验证异常或默认值污染
    for (const key of [
      'characterAnchor', 'yaoAnchor', 'encounter', 'yaoChange', 'versionHistory',
      'auraField', 'objectAnchor', 'reflection', 'linkedExperienceId', 'yaoProfile',
      'celestial', 'observationField', 'vrc', 'beadType', 'movementMeta', 'metadata',
      'coldStorage', 'sceneAnchor', 'factionAnchor', 'npcMovementMeta'
    ]) {
      if (bead[key] === undefined) delete bead[key];
    }

    // === Phase 1: 自动构建 yaoProfile（如果调用方未传入或需要重建）===
    // 方案 A 适配：检查 yaoProfile 缺失、hexagram 为空、或标记 _needsRebuild
    // ★40B 判例（2026-11-14·TD-20261114-DEEPGOVERN-40B 真根因）：pre('init') 旧戳 `_needsRebuild`
    //   会随保存落库（真库 2342 颗带戳·含模板 408）——物化/同步复制走本函数时，戳触发"重建"
    //   把模板原有的 hexagram/yaoOffsets/birthSnapshot **重建为空**（数据消灭·F5 锚实证）。
    //   判据：标记只在「真无内容」时才准重建；有内容（hexagram/动爻/生辰爻行）的珠**只清戳不重建**。
    const _hasYaoContent = (yp) => !!(yp && (
      yp.hexagram ||
      (Array.isArray(yp.yaoOffsets) && yp.yaoOffsets.length) ||
      (yp.birthSnapshot && Array.isArray(yp.birthSnapshot.lines) && yp.birthSnapshot.lines.length) ||
      (Array.isArray(yp.yaoArray) && yp.yaoArray.some((v) => v === 1))   // ★P3 6a：yaoArray 含阳爻也算有内容（漏型补）
    ));
    let needsRebuild = !bead.yaoProfile || bead.yaoProfile === null ||
                         (!bead.yaoProfile.hexagram && !bead.yaoProfile.birthSnapshot) ||
                         bead.yaoProfile._needsRebuild === true;
    if (needsRebuild && bead.yaoProfile && bead.yaoProfile._needsRebuild === true && _hasYaoContent(bead.yaoProfile)) {
      delete bead.yaoProfile._needsRebuild;   // 戳是旧误标·清戳保内容
      needsRebuild = false;
    }
    if (needsRebuild && !bead.ownerType) {
      Logger.warn('[ChronicleService] yaoProfile 需要重建但 ownerType 缺失，跳过重建 — 调用方可能遗漏 ownerType。entryId:', bead.entryId || '(none)');
    }
    if (needsRebuild && bead.ownerType && data.__preserveMissingYaoProfile !== true) {
      try {
        // 防御性兜底：角色珠子若带有 characterAnchor 卦名，优先按角色本命卦构建完整 yaoProfile
        if (bead.ownerType === 'character' && bead.characterAnchor?.hexagramName) {
          bead.yaoProfile = YaoProfileBuilder.fromCharacter({
            congenital: { hexagram: { name: bead.characterAnchor.hexagramName } }
          });
        } else {
          bead.yaoProfile = YaoProfileBuilder.createEmpty(bead.ownerType);
        }
        // 清除重建标记（如果来自 pre('init') 标记）
        if (bead.yaoProfile && bead.yaoProfile._needsRebuild) {
          delete bead.yaoProfile._needsRebuild;
        }
      } catch (e) {
        Logger.warn('[ChronicleService] yaoProfile 自动构建失败:', e.message);
      }
    }

    // 检测高光时刻（对所有玩家/角色事件，覆盖 dialogue/relationship/experience/move/celestial/world 等）
    if (bead.ownerType === 'player' || bead.ownerType === 'character') {
      const meta = coreMomentDetector.detect(
        bead.summary,
        bead.flesh,
        bead.eventType
      );
      bead.experienceMeta = meta;
      bead.coreMomentPreserved = meta.isCoreMoment;
    }

    // 若调用方传入了 aura 字符串，同步写入 beadManifest.aura.summary 供前端兜底读取
    if (bead.aura && bead.beadManifest && bead.beadManifest.aura) {
      bead.beadManifest.aura.summary = bead.aura;
    }

    return bead;
  }

  /**
   * 记录一条珠子
   * @param {Object} data - 珠子数据
   * @param {Object} options - 可选参数
   * @param {mongoose.ClientSession} options.session - MongoDB 事务 session
   */
  /**
   * ★SURGE-20260920-U1（观测台 UX 追平批·雷定音 2026-09-20）：scene 珠 sceneAnchor 补齐
   *
   * 语义：scene 珠锚以 scenes 集合真值为权威——
   *   ① 调用方已填有效 depth（!= null）→ 原样信任（recordSceneEvent 等已自填路径零回归·不重复查库）；
   *   ② 未填/空壳 → 查 Scene.findOne({gameId, sceneId}) 补全 sceneId/sceneName/depth 三件；
   *   ③ 查无场景/查询异常 → 降级返回原值，**不阻断写珠**（观测增强不得阻断生产写·FIX-1 原则）。
   *
   * ★拓展锚：场景锚语义扩展（如增 parentId/territoryId）只动本方法+schema sceneAnchor 定义；
   *   单测 tests/scene-anchor-fill.test.js；存量回填 scripts/backfill-scene-anchors.js。
   *
   * @private
   * @param {Object} data - record/recordBatch 的珠子数据（ownerType==='scene'）
   * @param {mongoose.ClientSession|null} session
   * @returns {Promise<Object>} 补齐后的 sceneAnchor
   */
  static async _ensureSceneAnchor(data, session = null) {
    const existing = data.sceneAnchor || {};
    if (existing.depth !== null && existing.depth !== undefined) {
      return existing; // 调用方已填有效锚 → 信任
    }
    try {
      const scene = await models.Scene.findOne(
        { gameId: data.gameId, sceneId: data.ownerId },
        null,
        session ? { session } : undefined
      ).lean();
      if (scene) {
        return {
          sceneId: scene.sceneId || data.ownerId,
          sceneName: scene.sceneName || existing.sceneName || data.ownerId,
          depth: scene.depth !== null && scene.depth !== undefined
            ? scene.depth
            : scenePath.getSceneDepth(scene)
        };
      }
    } catch (err) {
      // 降级：观测增强失败不阻断写珠
      Logger.warn('[ChronicleService] sceneAnchor 补齐失败（降级原样）:', err.message);
    }
    return existing;
  }

  static async record(data, options = {}) {
    // #region debug-point A:chronicle-record-start
    __dbgReport('A', 'chronicleService.js:record', 'ChronicleV2 record 入口', { gameId: data.gameId, saveId: data.saveId, ownerType: data.ownerType, ownerId: data.ownerId, eventType: data.eventType });
    // #endregion
    try {
      const session = options.session || null;
      // ★SURGE-20260920-U1：scene 珠锚自动补齐（观测台 UX 追平批）——sceneAnchor 以 scenes 集合
      //   真值为权威；调用方已填有效 depth 则信任不重复查（recordSceneEvent 路径零回归）；
      //   查无场景降级不阻断写珠（观测增强不得阻断生产写）。
      if (data.ownerType === 'scene' && data.ownerId) {
        data.sceneAnchor = await this._ensureSceneAnchor(data, session);
      }
      const bead = this._buildBead(data);

      // 创建珠子（支持事务 session）
      const created = session
        ? await new models.ChronicleV2(bead).save({ session })
        : await models.ChronicleV2.create(bead);

      // #region debug-point A:chronicle-record-success
      __dbgReport('A', 'chronicleService.js:record', 'ChronicleV2 record 成功', { gameId: data.gameId, saveId: data.saveId, entryId: created.entryId });
      // #endregion
      Logger.debug(`[ChronicleService] 记录珠子：${created.entryId} (${bead.layerType}-${bead.layer})`);

      // Phase A：通过 CondensationScheduler 路由（替代直接触发凝练）
      this._scheduleCondensation(created, data.userId);
      // ★C 组（2026-12-29 雷定音）：L1 对话/传音增量异步补向量（供原生向量召回暗号；fire-and-forget 不阻塞主链，test 默认跳过）
      try { require('./nativeRecallChannels').scheduleAsyncBeadVectorWrite(created, data.userId || created.userId || null); } catch (_) { /* 补向量非主链 */ }

      return created;
    } catch (err) {
      // #region debug-point A:chronicle-record-error
      __dbgReport('A', 'chronicleService.js:record', 'ChronicleV2 record 失败', { gameId: data.gameId, saveId: data.saveId, error: err.message, stack: err.stack?.substring(0, 500) });
      // #endregion
      Logger.error('[ChronicleService] 记录失败：', err.message);
      throw err;
    }
  }

  /**
   * 批量记录珠子（B11 优化）
   *
   * 与逐条 record() 的区别：
   *   - 使用 insertMany 一次写入，减少 DB 往返
   *   - 自动分配递增的 entryId，保证顺序
   *   - 支持事务 session
   *   - 不经过 recordWorldEvent()，调用方需自行构造完整 beadData
   *
   * @param {Array<Object>} beadDataList - 珠子数据数组（每项可直接传给 _buildBead）
   * @param {Object} options - { session }
   * @returns {Array<Object>} 创建的珠子数组
   */
  static async recordBatch(beadDataList, options = {}) {
    if (!beadDataList || beadDataList.length === 0) return [];

    const session = options.session || null;
    const now = Date.now();

    // 预处理：构建 bead 文档并保证顺序
    const beads = [];
    for (let i = 0; i < beadDataList.length; i++) {
      const data = beadDataList[i];
      // ★SURGE-20260920-U1：recordBatch 对称补齐（scene 珠批量写入同样以 scenes 集合真值为锚）
      if (data.ownerType === 'scene' && data.ownerId) {
        data.sceneAnchor = await this._ensureSceneAnchor(data, session);
      }
      // 为批量写入的珠子生成更稳定的 entryId（含序号）
      if (!data.entryId) {
        data.entryId = `chnv2_${now}_${i}_${Math.floor(Math.random() * 10000)}`;
      }
      const bead = this._buildBead(data);
      // 设置 prevBeadId（如果当前不是第一个）
      if (i > 0) {
        bead.prevBeadId = beads[i - 1].entryId;
      }
      beads.push(bead);
    }

    let created;
    try {
      // 使用 insertMany 批量写入
      created = session
        ? await models.ChronicleV2.insertMany(beads, { session, ordered: true })
        : await models.ChronicleV2.insertMany(beads, { ordered: true });
    } catch (err) {
      Logger.error('[ChronicleService] 批量记录失败：', err.message);
      await this._attachBatchFailureEvidence(err, beadDataList, beads, session);
      throw err;
    }

    Logger.debug(`[ChronicleService] 批量记录珠子: ${created.length} 颗`);

    // 全成功只按本次 insertMany 返回集触发；侧链异常不改写成功回执。
    for (const bead of created) this._runWorldEventWriteHooks(bead);
    return created;
  }

  /** P0-A4：关系 AI 的唯一写后触发口。返回“已触发”而不是“AI 已成功”。 */
  static _triggerWorldEventRelation(bead, userId = null) {
    if (!bead?.entryId || bead.eventType !== 'faction_change' || bead.metadata?._factionTrigger !== 'faction_rel') return false;
    try {
      const relationService = require('./factionRelCondenseService');
      const relationInput = {
        gameId: bead.gameId,
        saveId: bead.saveId,
        bead,
        userId: userId || bead.userId
      };
      // task-58：显式测试/fixture 在进入凝练服务前即截断，环境或全局 key 无权越过。
      const guardReason = relationService.getFactionRelAIGuardReason(relationInput);
      if (guardReason) {
        const data = bead.data || {};
        const metadata = bead.metadata || {};
        const main = data.factionName || metadata._factionName || '-';
        const target = data.targetFactionName || metadata._factionTargetName || '-';
        try {
          probe('势力关系-凝练', `出=测试AI禁触 原因=${guardReason} 主=${main || '-'} 对=${target || '-'} 珠=${bead.entryId}`);
        } catch (_) { /* 埋点静默 */ }
        return false;
      }
      relationService.condenseFactionRel(relationInput).catch(() => {});
      return true;
    } catch (_) {
      return false;
    }
  }

  /** 写后两件既有侧链；任一 hook 异常均不得覆盖写口结果。 */
  static _runWorldEventWriteHooks(bead) {
    try { this._scheduleCondensation(bead, bead.userId); } catch (e) {
      Logger.warn('[ChronicleService] 批量写后凝练触发失败（不覆盖写结果）:', e.message);
    }
    this._triggerWorldEventRelation(bead, bead.userId);
  }

  /** 稳定键序；剔除持久化/链路 id，保留 null、空串、空数组与空对象。 */
  static _normalizeWorldEventFingerprintValue(value) {
    if (value === null || typeof value !== 'object') return value;
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) return value.map(v => this._normalizeWorldEventFingerprintValue(v));
    if (typeof value.toHexString === 'function') return value.toHexString();
    const out = {};
    for (const key of Object.keys(value).sort()) {
      // Mongoose 子文档 _id 每次实例化都会变化，不是世界事件事实。
      if (key === '_id' || key === '__v' || key === '__a4') continue;
      const val = value[key];
      if (typeof val === 'undefined' || typeof val === 'function') continue;
      out[key] = this._normalizeWorldEventFingerprintValue(val);
    }
    return out;
  }

  /**
   * P0-A4 只用于内存对账的 semanticFingerprint，不写入 Schema。
   * 先经真 _buildBead + ChronicleV2 物化默认值，再对读回文档使用同一投影，避免“原始 partial≠库内完整”假冲突。
   */
  static _worldEventSemanticFingerprint(data) {
    const plain = data && typeof data.toObject === 'function' ? data.toObject({ minimize: false }) : data;
    const materialized = new models.ChronicleV2(this._buildBead(plain || {})).toObject({ minimize: false });
    const metadata = { ...(materialized.metadata || {}) };
    if (metadata.coordTrace && typeof metadata.coordTrace === 'object') {
      metadata.coordTrace = { ...metadata.coordTrace };
      delete metadata.coordTrace.writeMode;
    }
    const semantic = {
      gameId: materialized.gameId,
      saveId: materialized.saveId,
      userId: materialized.userId,
      eventType: materialized.eventType,
      ownerType: materialized.ownerType,
      ownerId: materialized.ownerId,
      layer: materialized.layer,
      layerType: materialized.layerType,
      spacetime: materialized.spacetime,
      summary: materialized.summary,
      flesh: materialized.flesh,
      narrativeDensity: materialized.narrativeDensity,
      source: materialized.source,
      authorLocked: materialized.authorLocked,
      schemaVersion: materialized.schemaVersion,
      yaoProfile: materialized.yaoProfile,
      celestial: materialized.celestial,
      metadata
    };
    const normalized = this._normalizeWorldEventFingerprintValue(semantic);
    return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
  }

  static _expectedWorldEventFingerprint(data, bead) {
    return data?.__a4?.semanticFingerprint || this._worldEventSemanticFingerprint(bead || data);
  }

  static _matchesWorldEventReadback(row, data, bead) {
    if (!row) return false;
    const expected = bead || this._buildBead(data);
    if (row.gameId !== expected.gameId || row.saveId !== expected.saveId || row.eventType !== expected.eventType) return false;
    return this._worldEventSemanticFingerprint(row) === this._expectedWorldEventFingerprint(data, expected);
  }

  static async _readBackAttemptedWorldEvents(attemptedEntryIds, session = null) {
    let query = models.ChronicleV2.find({ entryId: { $in: attemptedEntryIds } });
    if (session) query = query.session(session);
    return query.lean();
  }

  /** 同 id duplicate 后再核一次；只读，不补写。 */
  static async _readBackOneWorldEvent(entryId, session = null) {
    const rows = await this._readBackAttemptedWorldEvents([entryId], session);
    return rows.find(row => row.entryId === entryId) || null;
  }

  /**
   * ordered=true 预校验/服务端写错误的读回证据附在原异常上。
   * 只有“本次 insertedDocs 候选 + id/fingerprint 读回相符”者补写后 hook；preexisting 不重放。
   */
  static async _attachBatchFailureEvidence(err, beadDataList, beads, session) {
    const attemptedEntryIds = beads.map(bead => bead.entryId);
    const insertedCandidateIds = (err.insertedDocs || []).map(bead => bead.entryId).filter(Boolean);
    const validation = err?.name === 'ValidationError';
    const orderedWrite = validation || err?.code === 11000 ||
      (Array.isArray(err?.writeErrors) && err.writeErrors.length > 0) ||
      (Array.isArray(err?.result?.result?.writeErrors) && err.result.result.writeErrors.length > 0);
    const evidence = {
      stage: validation ? 'batch-validate' : 'batch-insert',
      recoverable: orderedWrite,
      attemptedEntryIds,
      insertedCandidateIds,
      readbackComplete: false,
      rowsById: new Map(),
      confirmedInsertedIds: []
    };
    try { err.a4Batch = evidence; } catch (_) { return; }
    if (!orderedWrite) return;

    try {
      const rows = await this._readBackAttemptedWorldEvents(attemptedEntryIds, session);
      for (const row of rows) evidence.rowsById.set(row.entryId, row);
      evidence.readbackComplete = true;
      const inserted = new Set(insertedCandidateIds);
      for (let i = 0; i < beads.length; i++) {
        const bead = beads[i];
        if (!inserted.has(bead.entryId)) continue;
        const row = evidence.rowsById.get(bead.entryId);
        if (!this._matchesWorldEventReadback(row, beadDataList[i], bead)) continue;
        evidence.confirmedInsertedIds.push(bead.entryId);
        this._runWorldEventWriteHooks(row);
      }
    } catch (readErr) {
      evidence.stage = 'batch-readback';
      evidence.recoverable = false;
      evidence.readbackComplete = false;
      evidence.readbackError = readErr.message;
    }
  }

  /**
   * Phase A：通过 CondensationScheduler 路由凝练事件
   * 替代原有的 _triggerConsolidation 直接入队方式
   */
  static _scheduleCondensation(bead, userId = null) {
    // TD-B2·B2-08（M1 必改·2026-09-01）：潜龙珠凝练豁免守卫——过去态珠生成即定型（TD-A 边界「凝练链
    // 不延伸」执法落点·模板/档内双面覆盖）。condensationScheduler.route()（services/condensationScheduler.js·原 :148-165·今 :98）入队无档校验无时间窗，
    // hour 层潜龙珠必入队被凝——143 清单特别核查①实勘实证。队列/引擎本体零触碰（仅此一行守卫）。
    if (bead?.qianlong) return;
    // ★P3b（2026-11-13 · DESIGN §四不变量 4）：开场珠**生成即定型** —— metadata.opening 标记 ⇒ 凝练豁免
    //   （作者既定事实不许 AI 二次凝练改写；照上一行 qianlong 体例，一行守卫）
    if (bead?.metadata?.opening) return;
    const scheduler = getCondensationScheduler();
    if (!scheduler) {
      // 降级：CondensationScheduler 未加载，回退到原有逻辑
      this._triggerConsolidationLegacy(bead, userId);
      return;
    }

    // 异步路由，不阻塞主流程
    scheduler.route({
      event: 'bead_created',
      bead: bead,
      gameId: bead.gameId,
      saveId: bead.saveId,
      ownerType: bead.ownerType,
      ownerId: bead.ownerId,
      userId: userId
    }).catch(err => {
      Logger.error('[ChronicleService] CondensationScheduler 路由失败:', err.message);
      // 降级：调度失败时，直接入队（不丢失凝练）
      this._triggerConsolidationLegacy(bead, userId);
    });
  }

  /**
   * 原有凝练触发逻辑（降级保留）
   * 当 CondensationScheduler 不可用时回退到此逻辑
   *
   * NOTE-20260622: 日凝练调用方说明
   *   本方法仅处理单颗珠子写入时的降级逻辑（辰级L1触发日凝练）。
   *   实际跨天统一触发日凝练的调用方为：
   *     - userSaves.js `triggerDayConsolidationRange`（/:id/move 内·原 :556·今 :1456）— TimeEngine.advance() 后手动触发
   *     - userSaves.js `triggerDayConsolidationRange`（/:id/time 内·原 :660·今 :1691）— 快进/推进存档时间后
   *     - `dialogueBeadService.closeDialogue` 跨天触发（原 dialogueService.js:559·今 dialogueBeadService.js:1482）— 对话结束后
   *   （★TD-20261115-WORLDCOND-FIX 件④：三处已改日级 Range·锁位档 D2 顺手修本注释的陈旧行号；
   *     Range 内部仍逐日调 triggerDayConsolidation()，不经过本方法。）
   *   如需统一收拢跨天检测逻辑，见 TODO-ARCH: 将 triggerDayConsolidation
   *   调用收拢至 TimeEngine.advance() 内部，由 crossedHours 统一处理。
   */
  static _triggerConsolidationLegacy(bead, userId = null) {
    if (bead.layer !== 1) return; // 仅辰 L1 触发凝练
    if (bead.experienceMeta?.isCoreMoment) return; // 高光时刻跳过

    // 单珠写入时的降级逻辑：辰级L1触发日凝练
    // 跨天统一触发请使用 triggerDayConsolidation()，由调用方在适当时机调用
  }

  /**
   * @deprecated 使用 _scheduleCondensation 替代
   * 保留以兼容可能的外部调用
   */
  static _triggerConsolidation(bead, userId = null) {
    this._scheduleCondensation(bead, userId);
  }

  /**
   * 跨天时统一触发日凝练（为当天所有有未凝缩辰珠的 owner 触发）
   */
  static async triggerDayConsolidation(gameId, saveId, year, month, day, userId = null) {
    probe('日凝练-触发', `${year}年${month}月${day}日 (gameId=${gameId}, saveId=${saveId})`);
    try {
      // gameId 单一来源校验：必须等于 save.gameId，防止 dhjq1 等硬编码导致查询不到珠子
      const saveRecord = await models.UserSave.findById(saveId).lean();
      if (saveRecord && saveRecord.gameId && saveRecord.gameId !== gameId) {
        Logger.error(`[ChronicleService.triggerDayConsolidation] gameId 不一致: 请求=${gameId}, 存档真实=${saveRecord.gameId}`);
        throw new Error(`gameId mismatch: 请求参数 ${gameId} 与存档 ${saveId} 的真实 gameId ${saveRecord.gameId} 不一致`);
      }

      // DEBT-14：userId 为空时回退到存档归属。
      // 背景：无认证调用（测试脚本）或 Token 过期（optionalAuth 静默放行）时，
      // req.userId 为 undefined → 凝练引擎收不到 userId → AIConfigResolver 不被调用
      // → 静默降级为兜底摘要 + Embedding 失败。存档归属来自数据库，非客户端输入，可信。
      let effectiveUserId = userId;
      if (!effectiveUserId && saveRecord?.userId) {
        effectiveUserId = saveRecord.userId.toString();
        Logger.info(`[ChronicleService.triggerDayConsolidation] userId 为空，回退存档归属 userId`);
      }

      // 查找当天所有有未凝缩 L1 珠子的 distinct owner
      // ★C2-2（T-07 · P1-20261021-C2 §一 C2-3）：**变爻态（blocked）的 L1 珠不进正常日凝练**——
      //   B1 已定"blocked 珠永不被凝练（skip+cold）"，trigger 侧必须同口径排除，
      //   否则 blocked-only + trail 的 owner 会走正常任务并试图凝练被排除的珠。
      const owners = await models.ChronicleV2.aggregate([
        { $match: {
          gameId, saveId, layer: 1,
          'spacetime.year': year, 'spacetime.month': month, 'spacetime.day': day,
          condensedTo: { $exists: false },
          'metadata.consolidationBlocked': { $ne: true },
          // ★2026-12-25 L-06 补功课（凝练源池 taint 漏闸修复）：tainted 珠永不进正常日凝练候选（与雷批 tainted 不凝练一致）；
          //   注意下方 allL1Owners 故意不排 tainted（它负责判存在性并阻挡 trail-only 旁支），仅在此处排候选。
          'metadata.claimsAudit.tainted': { $ne: true }
        }},
        { $group: {
          _id: { ownerType: '$ownerType', ownerId: '$ownerId' },
          entryId: { $first: '$entryId' }
        }}
      ]);

      // ★C2-2：同日**全部** L1 owner（不过滤 blocked）——只用来判定"该 owner 当日有没有 L1 珠"。
      //   有 blocked L1 ⇒ **不是** trail-only ⇒ 不入 only（C2-2c：blocked+trail 不产珠）。
      const allL1Owners = await models.ChronicleV2.aggregate([
        { $match: {
          gameId, saveId, layer: 1,
          'spacetime.year': year, 'spacetime.month': month, 'spacetime.day': day,
          condensedTo: { $exists: false }
        }},
        { $group: { _id: { ownerType: '$ownerType', ownerId: '$ownerId' } } }
      ]);
      const ownerKey = (ownerType, ownerId) => `${ownerType || ''}\u0000${ownerId || ''}`;
      const hasL1 = new Set();
      const blockedOwners = new Set();
      for (const o of (Array.isArray(allL1Owners) ? allL1Owners : [])) {
        if (!o || !o._id) continue;
        const k = ownerKey(o._id.ownerType, o._id.ownerId);
        hasL1.add(k);
      }
      const normalKeys = new Set((Array.isArray(owners) ? owners : []).map(o => ownerKey(o._id.ownerType, o._id.ownerId)));
      for (const k of hasL1) if (!normalKeys.has(k)) blockedOwners.add(k);

      // ★C2-2/Y-C3（P1 §一 C2-3/C2-5）：按 `gameTime` 同一日分组读 trail，找出
      //   "该日有 trail 但无 L1 珠"的 owner（player/character；scene/world 不在 only 范围，
      //   由既有 scene/world 分支处理，防"在 only 前被吞"）。owner 从 trail 条目自带字段读。
      const trail = (saveRecord && saveRecord.data && saveRecord.data.worldState
        && Array.isArray(saveRecord.data.worldState.positionTrail))
        ? saveRecord.data.worldState.positionTrail
        : [];
      const trailByOwner = new Map();
      for (const t of trail) {
        if (!t || typeof t !== 'object') continue;
        const ownerType = String(t.ownerType || '');
        const ownerId = String(t.ownerId || '');
        if (!ownerId || (ownerType !== 'player' && ownerType !== 'character')) continue;
        const gt = t.gameTime;
        if (!gt || Number(gt.year) !== Number(year) || Number(gt.month) !== Number(month) || Number(gt.day) !== Number(day)) continue;
        const k = ownerKey(ownerType, ownerId);
        if (!trailByOwner.has(k)) trailByOwner.set(k, { ownerType, ownerId, entries: [] });
        trailByOwner.get(k).entries.push(t);
      }
      const onlyOwners = [];
      for (const [k, info] of trailByOwner) {
        if (hasL1.has(k)) continue;   // 有 L1（含 blocked-only）⇒ 混合/blocked 日，不走 only
        onlyOwners.push(info);
      }

      // ★C2-2 探针：owner/day/有L1/有trail/blocked/动作（grep `日凝练-moveCondensed-enqueue`）
      const probeEnqueue = (info, action, isBlocked = false) => {
        try {
          const k = ownerKey(info.ownerType, info.ownerId);
          probe('日凝练-moveCondensed-enqueue',
            `owner=${info.ownerType}/${info.ownerId} 日=${year}-${month}-${day}`
            + ` 有L1=${hasL1.has(k) ? '是' : '否'} 有trail=${trailByOwner.has(k) ? '是' : '否'}`
            + ` blocked=${isBlocked ? '是' : '否'} 动作=${action}`
            // ★TD-20261115-WORLDCOND-FIX 件①丁-2：行尾补 saveId（多档同日志可归因——
            //   本次排查为此多跑一轮的教训·INV §五-3；saveId 是本函数 :654 形参·闭包可用）
            + ` saveId=${saveId}`);
        } catch (_) { /* 埋点静默 */ }
      };

      // ★C2-2c：blocked-only（有 L1 但全 blocked）且当日有 trail ⇒ 明确"不产珠"是设计，不是漏。
      //   ★必须在"无 L1 珠早退"**之前**打，否则 blocked-only 日会被早退吞掉探针。
      for (const k of blockedOwners) {
        if (!trailByOwner.has(k)) continue;
        const parts = k.split('\u0000');
        probeEnqueue({ ownerType: parts[0], ownerId: parts[1] }, '跳过:blocked', true);
      }

      if (owners.length === 0 && onlyOwners.length === 0) {
        Logger.debug(`[ChronicleService] 跨天无待凝缩辰珠: ${year}-${month}-${day}`);
        return;
      }

      const scheduler = getCondensationScheduler();
      // ★收口补齐（P3 条件 B）：混合日正常任务也要带 moveCondensedSnapshot（**不**设 only）；
      //   flow 引用由 `_handleConsolidateDay` 在 C1 产物出来后补（此处只交 trail 行程）。
      let ConsolidationEngine = null;
      try { ConsolidationEngine = require('./consolidationEngine'); } catch (e) {
        Logger.warn('[ChronicleService] 凝缩引擎加载失败，本日 moveCondensed 额外任务降级:', e.message);
      }

      for (const owner of owners) {
        const ownerType = owner._id.ownerType;
        const ownerId = owner._id.ownerId;
        // ★混合日：该 owner 当日也有 trail ⇒ 正常任务附 `moveCondensedSnapshot`（无 trail 不加键）
        let taskExtras = null;
        const trailInfo = trailByOwner.get(ownerKey(ownerType, ownerId));
        if (trailInfo && ConsolidationEngine) {
          try {
            const snapshot = await ConsolidationEngine.buildMoveCondensedDayRecord({
              gameId, ownerType, ownerId,
              gameTime: { year, month, day },
              trail: trailInfo.entries,
              flowCondensed: null
            });
            if (snapshot) taskExtras = { moveCondensedSnapshot: snapshot };
          } catch (e) {
            Logger.warn(`[ChronicleService] 混合日 moveCondensed bundle 构建失败（owner=${ownerType}/${ownerId}）:`, e.message);
          }
        }

        if (scheduler) {
          // Phase A：通过调度器路由
          await scheduler.route({
            event: 'day_consolidation',
            bead: { entryId: owner.entryId, layer: 1, layerType: 'hour', spacetime: { year, month, day } },
            gameId, saveId,
            ownerType,
            ownerId,
            userId: effectiveUserId,
            ...(taskExtras ? { taskExtras } : {})
          });
        } else {
          // 降级：直接入队
          getCondenserQueue().add({
            type: 'consolidate_day',
            entryId: owner.entryId,
            gameId, saveId,
            ownerType,
            ownerId,
            userId: effectiveUserId,
            year, month, day,
            ...(taskExtras || {})
          });
        }

        probeEnqueue({ ownerType, ownerId }, taskExtras ? '正常任务+moveCondensed' : '正常任务');
        Logger.info(`[ChronicleService] 跨天触发日凝练: ${ownerType}/${ownerId}, ${year}-${month}-${day}`);
      }

      // ★★C2-2 · **纯凝缩日**（无 L1 珠、只有 trail）：在"无 L1 珠早退"之后仍必须入队
      //   （所以整段在早退判定之后、正常 owner 循环之后）。任务带 `moveCondensedOnly` +
      //   `moveCondensedSnapshot`，由 `_handleConsolidateDay` 既有分支产/更新唯一 L2 日珠；
      //   ★不在这里建珠、不新增写口；bundle 由既有 `buildMoveCondensedDayRecord` 从 trail 构建。
      if (onlyOwners.length) {
        for (const info of onlyOwners) {
          if (!ConsolidationEngine) break;
          let snapshot = null;
          try {
            snapshot = await ConsolidationEngine.buildMoveCondensedDayRecord({
              gameId, ownerType: info.ownerType, ownerId: info.ownerId,
              gameTime: { year, month, day },
              trail: info.entries,
              flowCondensed: null
            });
          } catch (e) {
            Logger.warn(`[ChronicleService] 纯凝缩日 bundle 构建失败（跳过 owner=${info.ownerType}/${info.ownerId}）:`, e.message);
          }
          if (!snapshot) {
            probeEnqueue(info, '跳过:无bundle');
            continue;
          }
          const taskExtras = { moveCondensedOnly: true, moveCondensedSnapshot: snapshot };
          const beadStub = { layer: 1, layerType: 'hour', spacetime: { year, month, day } };
          if (scheduler) {
            await scheduler.route({
              event: 'day_consolidation',
              bead: beadStub,
              gameId, saveId,
              ownerType: info.ownerType,
              ownerId: info.ownerId,
              userId: effectiveUserId,
              taskExtras
            });
          } else {
            getCondenserQueue().add({
              type: 'consolidate_day',
              gameId, saveId,
              ownerType: info.ownerType,
              ownerId: info.ownerId,
              userId: effectiveUserId,
              year, month, day,
              ...taskExtras
            });
          }
          probeEnqueue(info, '入队only');
          Logger.info(`[ChronicleService] 跨天触发纯凝缩日: ${info.ownerType}/${info.ownerId}, ${year}-${month}-${day}, 行程=${snapshot.journeys ? snapshot.journeys.length : 0}`);
        }
      }
    } catch (err) {
      // gameId 不一致属于契约错误，必须抛出，禁止静默吞掉
      if (err.message && err.message.includes('gameId mismatch')) {
        throw err;
      }
      Logger.error('[ChronicleService] 跨天日凝练触发失败:', err.message);
    }
  }

  /**
   * 跨月触发月凝练（观外 P3，GW-4 定音 A 聚合式，2026-08-18）
   *
   * 双产物（均为零 AI 结构化聚合——观外生产零 AI 铁律）：
   *   1. 世界月珠：当月未凝练 L2 世界日珠 → 调度器路由 consolidate_month
   *      → condenserQueue._handleWorldConsolidate('month') → consolidateWorld（规则引擎）
   *   2. 势力月珠：当月 faction_change 心跳珠按 metadata._factionName 分组
   *      → 势力月报（ownerType='faction', layer=3, eventType='faction_month'）
   *
   * 触发方：userSaves 时间推进路由（crossedHours 含 month）——与 triggerDayConsolidation 同源。
   * D8 边界：不开后台自转时钟，一切由玩家推进驱动。
   *
   * @param {Number} year - 刚过去的年份（调用方传推进前的旧时间）
   * @param {Number} month - 刚过去的月份
   */
  static async triggerMonthConsolidation(gameId, saveId, year, month, userId = null) {
    probe('P3-月凝练', ` 月凝练触发: ${year}年${month}月 (gameId=${gameId}, saveId=${saveId})`);
    try {
      // gameId 单一来源校验（与 triggerDayConsolidation 同契约）
      const saveRecord = await models.UserSave.findById(saveId).lean();
      if (saveRecord && saveRecord.gameId && saveRecord.gameId !== gameId) {
        Logger.error(`[ChronicleService.triggerMonthConsolidation] gameId 不一致: 请求=${gameId}, 存档真实=${saveRecord.gameId}`);
        throw new Error(`gameId mismatch: 请求参数 ${gameId} 与存档 ${saveId} 的真实 gameId ${saveRecord.gameId} 不一致`);
      }

      let effectiveUserId = userId;
      if (!effectiveUserId && saveRecord?.userId) {
        effectiveUserId = saveRecord.userId.toString();
      }

      // ═══ 产物一：世界月珠（路由世界 L2 日珠 → consolidate_month）═══
      // GW-019 时序修复（2026-08-18 实测抓获）：跨月触发时刻当月日凝练多数还在队列里，
      // 守卫若只认「已存在的 L2 日珠」会把世界月珠永久错失。改为认「当月有任何未凝练
      // 世界珠（L1 辰珠或 L2 日珠）」即路由——真正的素材在任务处理时（cold 批后）现查；
      // 队列内 FIFO（日任务先入队）+ 同 owner 保序（月阻于在飞日）保证月任务执行时日珠已齐。
      // ★★TD-20261115-REG4-GOV 批④ 触发侧 exists 闸（雷裁·WATCH-20261115-REG4 §案④）：
      //   本路由原**零「已有月珠」判据**——同月二次触发且有料 ⇒ handler 产第二颗
      //   （暗卫：handler 月/年支无条件 create·与 RECONDENSE 日级同构·未爆）。
      //   补：当月已有世界月珠 ⇒ 跳过路由（照角色/场景月路由 `:1083-1087` 的 exists 成法）；
      //   ★handler 侧三支同闸（`condenserQueue._handleWorldConsolidate` 幂等闸）是治本双闸的另一道——
      //   本闸只是少一次空入队，挡不住其他入口，两闸不互替。
      const existingWorldMonth = await models.ChronicleV2.findOne({
        gameId, saveId,
        ownerType: 'world', ownerId: 'world',
        layer: 3, layerType: 'month',
        'spacetime.year': year, 'spacetime.month': month
      }).select('entryId').lean();
      if (existingWorldMonth) {
        Logger.info(`[ChronicleService] 世界月珠已存在 ${existingWorldMonth.entryId}，跳过产物一路由（${year}-${month}·幂等）`);
      }
      const worldDayBead = existingWorldMonth ? null : await models.ChronicleV2.findOne({
        gameId, saveId,
        ownerType: 'world', ownerId: 'world',
        layer: { $in: [1, 2] },
        'spacetime.year': year, 'spacetime.month': month,
        condensedTo: { $exists: false }
      }).lean();

      if (worldDayBead) {
        const scheduler = getCondensationScheduler();
        if (scheduler) {
          await scheduler.route({
            event: 'month_consolidation',
            bead: { entryId: worldDayBead.entryId, layer: 2, layerType: 'day', spacetime: { year, month } },
            gameId, saveId,
            ownerType: 'world',
            ownerId: 'world',
            userId: effectiveUserId
          });
        } else {
          getCondenserQueue().add({
            type: 'consolidate_month',
            entryId: worldDayBead.entryId,
            gameId, saveId,
            ownerType: 'world', ownerId: 'world',
            userId: effectiveUserId,
            year, month
          });
        }
        Logger.info(`[ChronicleService] 跨月触发世界月凝练: ${year}-${month}`);
      }

      // ═══ 产物二：势力月珠（A 聚合式，零 AI 结构化拼接）═══
      // 边界注记（P3 三岗复审）：聚合规则内联于此而非 consolidationEngine——
      // 势力聚合是「计数+模板拼接」的轻规则，与世界凝练（权重/维度提炼）不同构；
      // 与 consolidateWorld 内的 faction_change 维度为双轨引用（世界日珠归位 condensedTo，
      // 势力月珠仅 _sourceBeads 引用不归位）——A 聚合式设计如此，后续若势力规则增厚
      // 再下沉 consolidateFactionMonth()（留雷定音）。
      const factionBeads = await models.ChronicleV2.find({
        gameId, saveId,
        ownerType: 'world',
        eventType: 'faction_change',
        'spacetime.year': year, 'spacetime.month': month
      }).lean();

      const byFaction = {};
      for (const bead of factionBeads) {
        const fname = bead.metadata?._factionName;
        if (!fname) continue;
        if (!byFaction[fname]) byFaction[fname] = [];
        byFaction[fname].push(bead);
      }

      // 已存在同月势力月珠的势力跳过（幂等——重入安全）
      const existing = await models.ChronicleV2.find({
        gameId, saveId,
        ownerType: 'faction',
        layer: 3, layerType: 'month',
        'spacetime.year': year, 'spacetime.month': month
      }).lean();
      const doneSet = new Set(existing.map(b => b.ownerId));

      const TRIGGER_LABEL = {
        // ★M19-3：旧口径标注（存量不动）
        leader_move: '首领异动（旧口径·按位置变化）',
        leader_change: '首领易位',
        leader_travel: '首领出行',
        member_gather: '人马聚集',
        territory_change: '领地生变',
        conflict_spark: '冲突火星',
        faction_rel: '势力交涉',      // TD-20260908-FACTIONREL（S2）：势力间关系事件（同场/领地侵入·关系对·用名非ID）
        war: '战争易帜',          // W-D 修正⑤两表同议（TD-HUANGJI-V2-WD §9.3·占位词条·与 worldTrend CHANGE_TYPE_MAP 同值·值形 SLG 深化批再定）
        diplomacy: '外交易帜',
        occupation: '占领易帜'
      };

      const created = [];
      for (const [fname, beads] of Object.entries(byFaction)) {
        if (doneSet.has(fname)) continue;

        // 按触发原因分组计数
        const counts = {};
        for (const b of beads) {
          const reason = b.metadata?._factionTrigger || 'unknown';
          counts[reason] = (counts[reason] || 0) + 1;
        }
        const parts = Object.entries(counts)
          .map(([reason, n]) => `${TRIGGER_LABEL[reason] || '局势变动'} ${n} 起`)
          .join('，');
        const summary = `${fname}：${parts}。`;

        // TD-FACTION-P3 增补3：势力月珠 yaoProfile 填充（爻显影——YaoProfileBuilder.fromFaction 复用）
        // 实体卦象直取（首领本命卦快照于产出时刻）；无实体势力（字符串势力）回退空 faction 壳
        let yaoProfile;
        let factionDynamics = null;
        try {
          const YaoProfileBuilder = require('./yaoProfileBuilder');
          // [上帝眼] 直读模板——势力月珠聚合全局视角不属任何档（HJVP1-R3 上帝眼标记·SaveReadResolver.readTemplateOwnership 同义·P2 接入）
          const factionEntity = await models.Faction.findOne({ gameId, name: fname }).lean();
          yaoProfile = YaoProfileBuilder.fromFaction(null, { hexName: factionEntity?.hexagram || '' });
          if (factionEntity?.dynamics) {
            factionDynamics = {
              trend: factionEntity.dynamics.trend || 'stable',
              shiftReason: factionEntity.dynamics.shiftReason || '',
              gameTime: factionEntity.dynamics.gameTime || null
            };
          }
        } catch (e) {
          Logger.warn(`[ChronicleService] 势力月珠 yaoProfile 构建失败(${fname}):`, e.message);
        }

        const bead = await models.ChronicleV2.create({
          entryId: `chnv2_fm_${Date.now()}_${Math.floor(Math.random() * 10000)}_${fname}`,
          gameId, saveId,
          userId: effectiveUserId,
          layer: 3,
          layerType: 'month',
          ownerType: 'faction',
          ownerId: fname,
          eventType: 'faction_month',
          spacetime: { year, month, day: null, hour: null, calendarName: beads[0].spacetime?.calendarName || 'default' },
          summary,
          narrativeDensity: 'flesh',
          source: 'system',
          authorLocked: true,
          schemaVersion: 2,
          factionAnchor: { factionId: fname, factionName: fname },
          yaoProfile,   // TD-FACTION-P3 增补3：爻显影（会典 23 号 §5.3 宗门气质演化载体）
          metadata: {
            _sourceBeads: beads.map(b => b.entryId),
            _factionChangeCount: beads.length,
            _triggerCounts: counts,
            _factionDynamics: factionDynamics || undefined,   // TD-FACTION-P3：势力态势上下文（GW-017 消费端预留）
            _aggregated: 'P3-A'  // GW-4 A 聚合式产物标记
          }
        });
        created.push(bead.entryId);
        Logger.info(`[ChronicleService] 势力月珠: ${fname} ${year}-${month}（素材 ${beads.length} 颗）`);
        probe('P3-月凝练', ` 势力月珠产出: ${bead.entryId} | ${summary}`);
        probe('势力-月珠爻显影', `势力=${fname} hexagram=${yaoProfile?.hexagram || '待定'} trend=${factionDynamics?.trend || '-'} yaoArray=${JSON.stringify(yaoProfile?.yaoArray || [])}`);
      }

      // ═══ 产物三：角色/场景/应物月珠（GW-019 雷定音 2026-08-18：日月年都要补）═══
      // 历史缺口：角色月凝练从未有跨月自动触发（trigger-p40 脚本注释自述；旧 1 月月珠为手动产物）。
      // 与 triggerDayConsolidation 的 owners 聚合同构——聚合旧月有未凝练 L2 日珠的 owner，
      // 逐个路由 consolidate_month。角色走 AI 轨道（千目凝珠既有链路，不违反观外零 AI——非观外链路）。
      // 幂等：同 owner 同月已有 L3 月珠则跳过（角色月分支的处理器不查 condensedTo，需显式幂等）。
      let monthRoutedOwners = 0;
      // GW-019 时序修复：聚合 L1 辰珠或 L2 日珠（触发时当月日凝练多未落，只认 L2 会漏 owner）；
      // 若某 owner 的日凝练最终不足产出日珠，月任务处理时查无 L2 会静默跳过（幂等无害）。
      const monthOwners = await models.ChronicleV2.aggregate([
        { $match: {
          gameId, saveId, layer: { $in: [1, 2] },
          'spacetime.year': year, 'spacetime.month': month,
          condensedTo: { $exists: false },
          'metadata.claimsAudit.tainted': { $ne: true }
        }},
        { $group: { _id: { ownerType: '$ownerType', ownerId: '$ownerId' }, entryId: { $first: '$entryId' } } }
      ]);
      const schedulerForMonth = getCondensationScheduler();
      for (const owner of monthOwners) {
        const oType = owner._id.ownerType;
        const oId = owner._id.ownerId;
        if (oType === 'world' && oId === 'world') continue;  // 世界月珠已在产物一路由
        if (oType === 'faction') continue;                   // 势力月珠为产物二直接产出（不经队列）
        // 幂等：已有月珠跳过
        const exists = await models.ChronicleV2.findOne({
          gameId, saveId, ownerType: oType, ownerId: oId,
          layer: 3, layerType: 'month',
          'spacetime.year': year, 'spacetime.month': month
        }).lean();
        // ★TD-20261115-SCENE-OWNL1 件①补针（令文 §二-1 已授权「若无则本件补一针」·锁位档 §八-1）：
        //   scene 月任务此前**无入队专针**（本循环只在 :1111 打一行 Logger.info 总数，
        //   生产不可归因到具体场景）——针体带 owner/月/动作·saveId（与 日凝练-moveCondensed-enqueue
        //   同族体例·与既有 213 族零撞车已核）。
        if (oType === 'scene') {
          probe('月凝练-scene路由', `owner=${oId} 月=${year}-${month} 动作=${exists ? '跳过:已有月珠' : '路由入队'} saveId=${saveId}`);
        }
        if (exists) continue;

        if (schedulerForMonth) {
          await schedulerForMonth.route({
            event: 'month_consolidation',
            bead: { entryId: owner.entryId, layer: 2, layerType: 'day', spacetime: { year, month } },
            gameId, saveId,
            ownerType: oType, ownerId: oId,
            userId: effectiveUserId
          });
        } else {
          getCondenserQueue().add({
            type: 'consolidate_month',
            entryId: owner.entryId,
            gameId, saveId,
            ownerType: oType, ownerId: oId,
            userId: effectiveUserId,
            year, month
          });
        }
        monthRoutedOwners++;
      }
      if (monthRoutedOwners > 0) {
        Logger.info(`[ChronicleService] GW-019 角色/场景/应物月凝练路由: ${year}-${month} ×${monthRoutedOwners} owner`);
      }

      probe('P3-月凝练', ` 月凝练完成: ${year}年${month}月 | 世界月珠路由=${!!worldDayBead} | 势力月珠=${created.length} 颗 | 角色等月路由=${monthRoutedOwners}`);
      return { worldMonthTriggered: !!worldDayBead, factionMonthBeads: created, monthRoutedOwners };
    } catch (err) {
      if (err.message && err.message.includes('gameId mismatch')) {
        throw err;
      }
      Logger.error('[ChronicleService] 跨月月凝练触发失败:', err.message);
      return null;
    }
  }

  /**
   * 枚举两个时间点之间「已完结」的月份（含 old 所在月，不含 new 当月——当月未完结）。
   * 观外 P3 边界修复（R4）：快进一次跨 N 个月时中间月也要凝练。
   * @returns {Array<{year, month}>} 时间升序；无跨月返回空数组
   */
  static _enumerateCompletedMonths(oldTime, newTime) {
    let y = oldTime.year || 1;
    let m = oldTime.month || 1;
    const endY = newTime.year || 1;
    const endM = newTime.month || 1;
    const list = [];
    while (y < endY || (y === endY && m < endM)) {
      list.push({ year: y, month: m });
      m++;
      if (m > 12) { m = 1; y++; }
    }
    return list;
  }

  /**
   * 枚举两个时间点之间「已完结」的日子（含 old 所在日，不含 new 当日——当日未完结）。
   * ★TD-20261115-WORLDCOND-FIX 件④（丙并入乙案）：快进/跳跃一次跨 N 天时中间日也要凝练
   *   （INV §四-2 实证真洞「多日跳跃跳中间日」——月/年有 Range 成法，日级没有）。
   *   语义与 `_enumerateCompletedMonths`（:1129）**同构**：含 old 所在日·不含 new 当日；
   *   `new<=old ⇒ []`（与月版 while 判据天然同解·锁位档 R5）。
   *   ★进位只用 `TIME_HIERARCHY` 权威常量（`config/time-hierarchy.js:31-33`）——禁自写 30/12。
   * @returns {Array<{year, month, day}>} 时间升序；无跨天返回空数组
   */
  static _enumerateCompletedDays(oldTime, newTime) {
    let y = oldTime.year || 1;
    let m = oldTime.month || 1;
    let d = oldTime.day || 1;
    const endY = newTime.year || 1;
    const endM = newTime.month || 1;
    const endD = newTime.day || 1;
    const list = [];
    while (y < endY || (y === endY && (m < endM || (m === endM && d < endD)))) {
      list.push({ year: y, month: m, day: d });
      d++;
      if (d > TIME_HIERARCHY.DAY_PER_MONTH) { d = 1; m++; if (m > TIME_HIERARCHY.MONTH_PER_YEAR) { m = 1; y++; } }
    }
    return list;
  }

  /**
   * 跨月触发月凝练·范围版（观外 P3 R4）：对 old→new 之间每个已完结月逐月触发。
   * 调用方仍可用 crossedMonth 作快速判定；单月跨越时行为与单月版完全一致。
   */
  static async triggerMonthConsolidationRange(gameId, saveId, oldGameTime, newGameTime, userId = null) {
    const months = this._enumerateCompletedMonths(oldGameTime, newGameTime);
    const results = [];
    for (const { year, month } of months) {
      results.push(await this.triggerMonthConsolidation(gameId, saveId, year, month, userId));
    }
    return results;
  }

  /**
   * 跨天触发日凝练·范围版（★TD-20261115-WORLDCOND-FIX 件④）：对 old→new 之间
   * 每个已完结日逐日触发（含 old 日·不含 new 当日）。
   * 照 `triggerMonthConsolidationRange`（:1141-1148）成法 1:1；
   * 调用方仍可用 crossedDay 作快速判定；单日跨越时行为与单日版完全一致（锁位档 R5 阴性不变式）。
   * ★旧签名 `triggerDayConsolidation(gameId, saveId, year, month, day, userId)` **一字不动**
   *   （4 个 `_tmp_backfill*.js` + 测试/脚本依赖·锁位档 §六-6 禁做）。
   */
  static async triggerDayConsolidationRange(gameId, saveId, oldGameTime, newGameTime, userId = null) {
    const days = this._enumerateCompletedDays(oldGameTime, newGameTime);
    const results = [];
    for (const { year, month, day } of days) {
      results.push(await this.triggerDayConsolidation(gameId, saveId, year, month, day, userId));
    }
    return results;
  }

  /**
   * 跨年触发年凝练（GW-019 雷定音 2026-08-18：日→月→年都要补）。
   * 与月凝练同构双产物+owner 聚合：
   *   1. 世界年珠：当年未凝练 L3 世界月珠 → 调度器路由 consolidate_year
   *      （condenserQueue._handleWorldConsolidate 'year' 分支既有，consolidateWorld 规则引擎，零 AI）
   *   2. 角色/场景/应物年珠：聚合当年有未凝练 L3 月珠的 owner → 逐个路由
   *      （_handleConsolidateYear 角色分支既有，AI 轨道——千目凝珠既有链路）
   * 幂等：同 owner 同年已有 L4 年珠则跳过。
   */
  static async triggerYearConsolidation(gameId, saveId, year, userId = null) {
    Logger.info(`[ChronicleService] 跨年触发年凝练: ${year} (gameId=${gameId}, saveId=${saveId})`);
    probe('年凝练-触发', `${year}年 (gameId=${gameId}, saveId=${saveId})`);
    try {
      // gameId 单一来源校验（与 triggerDayConsolidation 同契约）
      const saveRecord = await models.UserSave.findById(saveId).lean();
      if (saveRecord && saveRecord.gameId && saveRecord.gameId !== gameId) {
        Logger.error(`[ChronicleService.triggerYearConsolidation] gameId 不一致: 请求=${gameId}, 存档真实=${saveRecord.gameId}`);
        throw new Error(`gameId mismatch: 请求参数 ${gameId} 与存档 ${saveId} 的真实 gameId ${saveRecord.gameId} 不一致`);
      }
      let effectiveUserId = userId;
      if (!effectiveUserId && saveRecord?.userId) {
        effectiveUserId = saveRecord.userId.toString();
      }

      // ★★TD-20261116-SM1-YEARREG 件②「年未满不产」闸（雷裁·治本批④生产验证早熟年珠案）：
      //   病：手动直调 triggerYearConsolidation(当年·未满) ⇒ 产「不完整年」的 L4 并冻结年链
      //   （exists 闸此后对该年永久跳过·月 4-12 的月珠永远进不了年珠）。
      //   判据与 Range 语义对齐（`triggerYearConsolidationRange` 只产 y<endY 的完整年）：
      //   **year >= 存档现行年（年未满·含当年）⇒ skip**；saveYear 读不到 ⇒ 放行
      //   （fail-open·自然触发全走 Range·本就完整年·不挡）。
      const saveYear = saveRecord?.data?.worldState?.gameTime?.year;
      if (Number.isFinite(saveYear) && year >= saveYear) {
        Logger.info(`[ChronicleService] 年凝练触发跳过：${year}年未满（存档现行年=${saveYear}·与 Range y<endY 语义对齐）`);
        probe('年凝练-触发', `${year}年 | 年未满跳过（存档现行年=${saveYear}）`);
        return { yearRoutedOwners: 0, skipped: 'year-not-complete' };
      }

      const scheduler = getCondensationScheduler();
      let routed = 0;

      // 聚合当年有未凝练 L2 日珠或 L3 月珠的 distinct owner（世界+角色+场景+应物统一走这一路）
      // 时序注：跨年触发时刻最后一月的月凝练刚入队（L3 未落），只认 L3 会漏 owner——认 L2∥L3，
      // 年任务处理时现查 L3；队列 FIFO + 同 owner 保序（年阻于在飞月/日）保证执行时月珠已齐。
      // ★★TD-20261116-YEARCHAIN 批④乙案（雷裁·INV-20261116-YEARCHAIN §二）：
      //   病（scene 年支结构性不被路由）：本聚合原 `layer:{2,3}` **不含 L1**——
      //   坊市/落星剑宗的未凝练料全是 L1（坊市 95 颗签到簿·落星剑宗 own 0），
      //   **连候选都不是**（对照：月链 monthOwners `:1085` 用 `layer:{1,2}`——域靠 L1 应象珠成为月候选）。
      //   修 = ①match 扩 `layer:{1,2,3}`（坊市 L1 可见；非 depth-4 场景被路由后由
      //   handler 层不配闸早退·无害）②场景候选的**直接父场景**一并纳入（落星剑宗 own 0·
      //   靠子女 L3 的情形——子地点被路由 ⇒ 其父（坊市/落星剑宗）也是年目标）。
      const yearOwners = await models.ChronicleV2.aggregate([
        { $match: {
          gameId, saveId,
          layer: { $in: [1, 2, 3] },
          'spacetime.year': year,
          condensedTo: { $exists: false },
          'metadata.claimsAudit.tainted': { $ne: true }
        }},
        { $group: { _id: { ownerType: '$ownerType', ownerId: '$ownerId' }, entryId: { $first: '$entryId' } } }
      ]);

      // ★批④乙案件①②：场景候选的直接父场景纳入（父任务自己过层不配闸：depth-4 匹配产年珠·
      //   depth-5 的父是 depth-4（坊市/落星剑宗）✓·depth-6 的父是 depth-5（被层不配挡·无害））。
      // ★★TD-20261116-SM67 甲案：父场景解析换 **parentRef 权威树**（治轩辕天都 13 家的父被
      //   前缀判成 zhongtian（应 xuanyuantian）·坊市的父被前缀判成 luoxing（应 qingqiu）——
      //   年路由的父纳入随之对；Scene 查不到/parentRef 缺失时回落前缀（保底）。
      const yearCandidateSet = new Map(yearOwners.map(o => [`${o._id.ownerType}::${o._id.ownerId}`, o]));
      for (const owner of yearOwners) {
        if (owner._id.ownerType !== 'scene') continue;
        try {
          const sceneDoc = await models.Scene.findOne({ gameId, sceneId: owner._id.ownerId }).select('parentRef').lean();
          const parentId = (sceneDoc && sceneDoc.parentRef) || scenePath.getParentSceneId(owner._id.ownerId);
          if (parentId && !yearCandidateSet.has(`scene::${parentId}`)) {
            yearCandidateSet.set(`scene::${parentId}`, { _id: { ownerType: 'scene', ownerId: parentId }, entryId: owner.entryId });
          }
        } catch (_) { /* 父场景解析失败不阻塞路由 */ }
      }

      for (const owner of yearCandidateSet.values()) {
        const oType = owner._id.ownerType;
        const oId = owner._id.ownerId;
        if (oType === 'faction') continue;  // 势力年珠未设计（A 聚合式只有月珠），跳过防误产
        // 幂等：已有年珠跳过
        const exists = await models.ChronicleV2.findOne({
          gameId, saveId, ownerType: oType, ownerId: oId,
          layer: 4, layerType: 'year',
          'spacetime.year': year
        }).lean();
        if (exists) continue;

        if (scheduler) {
          await scheduler.route({
            event: 'year_consolidation',
            bead: { entryId: owner.entryId, layer: 3, layerType: 'month', spacetime: { year } },
            gameId, saveId,
            ownerType: oType, ownerId: oId,
            userId: effectiveUserId
          });
        } else {
          getCondenserQueue().add({
            type: 'consolidate_year',
            entryId: owner.entryId,
            gameId, saveId,
            ownerType: oType, ownerId: oId,
            userId: effectiveUserId,
            year
          });
        }
        routed++;
      }

      probe('年凝练-触发', ` 年凝练路由完成: ${year}年 | owner×${routed}`);
      return { yearRoutedOwners: routed };
    } catch (err) {
      if (err.message && err.message.includes('gameId mismatch')) {
        throw err;
      }
      Logger.error('[ChronicleService] 跨年年凝练触发失败:', err.message);
      return null;
    }
  }

  /**
   * 跨年触发年凝练·范围版：对 old→new 之间每个已完结年逐年触发（不含 new 当年）。
   */
  static async triggerYearConsolidationRange(gameId, saveId, oldGameTime, newGameTime, userId = null) {
    const startY = oldGameTime?.year || 1;
    const endY = newGameTime?.year || 1;
    const results = [];
    for (let y = startY; y < endY; y++) {
      results.push(await this.triggerYearConsolidation(gameId, saveId, y, userId));
    }
    return results;
  }

  /**
   * 查询单个珠子
   */
  static async findByEntryId(entryId) {
    return await models.ChronicleV2.findOne({ entryId });
  }

  /**
   * 查询特定时间线的珠子
   */
  static async queryByOwner({ gameId, saveId, ownerType, ownerId, layer = null, layerType = null, limit = 50 }) {
    const query = { gameId, saveId, ownerType, ownerId };
    if (layer !== null) query.layer = layer;
    if (layerType !== null) query.layerType = layerType;

    return await models.ChronicleV2.find(query)
      .sort({
        'spacetime.origin': -1,
        'spacetime.epoch': -1,
        'spacetime.cycle': -1,
        'spacetime.era': -1,
        'spacetime.year': -1,
        'spacetime.month': -1,
        'spacetime.day': -1,
        'spacetime.hour': -1
      })
      .limit(limit);
  }

  /**
   * 查询高光时刻
   */
  static async queryCoreMoments({ gameId, saveId, ownerType = null, ownerId = null, limit = 20 }) {
    const query = {
      gameId,
      saveId,
      'experienceMeta.isCoreMoment': true
    };
    if (ownerType) query.ownerType = ownerType;
    if (ownerId) query.ownerId = ownerId;

    return await models.ChronicleV2.find(query)
      .sort({
        'spacetime.origin': -1,
        'spacetime.epoch': -1,
        'spacetime.cycle': -1,
        'spacetime.era': -1,
        'spacetime.year': -1,
        'spacetime.month': -1,
        'spacetime.day': -1
      })
      .limit(limit);
  }

  /**
   * 更新珠子
   */
  static async update(entryId, update) {
    return await models.ChronicleV2.findOneAndUpdate(
      { entryId },
      { $set: update },
      { new: true }
    );
  }

  /**
   * 记录场景事件珠子（Task-SCENE-01 新增）
   *
   * 场景事件包括：状态变化、事件触发、场景灾难、玩家进入/离开等
   * 不是所有场景事件都写入 scene 珠子——受最小凝练单元限制
   *
   * @param {Object} params
   * @param {String} params.gameId - 游戏ID
   * @param {String} params.saveId - 存档ID
   * @param {String} params.sceneId - 场景路径（ownerId）
   * @param {String} params.eventType - 事件类型：state_change / event_trigger / scene_enter / scene_leave / catastrophe
   * @param {String} params.summary - 事件摘要
   * @param {Object} params.spacetime - 时空坐标（含 sceneId 发生地）
   * @param {Object} params.metadata - 扩展元数据
   * @param {Boolean} params.authorLocked - 作者锁定
   * @param {String} params.userId - 用户ID（可选，供 Embedding 读取配置）
   * @returns {Object|null} 创建的 ChronicleV2 珠子或 null
   */
  static async recordSceneEvent(params) {
    const { gameId, saveId, sceneId, eventType, summary, spacetime, metadata = {}, authorLocked = false, userId } = params;

    try {
      // ① 查找场景
      const scene = await models.Scene.findOne({ gameId, sceneId });
      if (!scene) {
        Logger.warn(`[SceneBead] 场景未找到: ${sceneId}`);
        // 边界 case：中间层级场景不存在时，继续上达至父场景，避免事件丢失
        const parentSceneId = scenePath.getParentSceneId(sceneId);
        if (parentSceneId) {
          Logger.info(`[SceneBead] 场景 ${sceneId} 不存在，继续上达至 ${parentSceneId}`);
          return this.recordSceneEvent({ ...params, sceneId: parentSceneId });
        }
        return null;
      }

      // ② 最小凝练单元判定
      const isMinUnit = scenePath.isMinimalCondensationUnit(scene);
      if (!isMinUnit) {
        // ★★TD-20261116-SM67 甲案：事件上达落点换 **parentRef 权威树**（治 13 家事件错落
        //   zhongtian（永久悬空·SM-7）——落点应是 xuanyuantian（parentRef）·坊市 11 子地点/剑宗内/
        //   中天密室 parentRef=前缀父（不变）；parentRef 缺失时回落前缀（保底）。
        const parentSceneId = scene.parentRef || scenePath.getParentSceneId(sceneId);
        if (parentSceneId) {
          Logger.info(`[SceneBead] ${sceneId} 非最小凝练单元，事件上达至 ${parentSceneId}`);
          return this.recordSceneEvent({ ...params, sceneId: parentSceneId });
        }
        // 无父场景（根场景），直接写入
        Logger.info(`[SceneBead] ${sceneId} 为根场景且无父场景，直接写入`);
      }

      // ③ 构建场景 yaoProfile
      const sceneYaoProfile = await this._buildSceneYaoProfile(scene);

      // ④ 构建轻量 auraField：**L1 只造 `auraSignature`**、**不产向量**（`_buildSceneAuraField` 只返回
      //   `{ auraSignature }`）。向量的产生**全在凝练侧**：多珠主支（`consolidation/coreChain.js:614/:636`）
      //   ＋ **单珠退化支**（★E-1甲·2026-09-30 EXACT1A 批起·同文件 `:526-571`·与主支**同形**）。
      //   ★但真库迄今**恒走单珠退化支**（`condensedFrom` 长度恒 1），而**存量** 14 颗凝练珠与 L1 的 39 个
      //   空 `vector` 键**都产生于甲之前** ⇒ **场景象层今日恒空**（存量候选池 0·`INV-20260929-SCENEVEC`）。
      //   ★甲只让"**未来**的退化凝练珠各带一个向量"，**不解除**随后三道门：前置闸 `historicalAura`
      //   （`experienceContextBuilder.js` 场景层）、**0.6 阈值**、`auraSignature` **交叉验证**
      //   （`INV-20260930-SCENECHAIN §3.1`）⇒ **向量有了 ≠ 这层就活**。
      //   ★旧注留痕（④-22 · E-1丁 2026-09-29）：原逐字「构建轻量 auraField（仅 auraSignature，Embedding
      //   由凝练产物生成）」——而那条路**真库从未走到**（⑱ 注释与实现不符）。
      //   ★丁案文本留痕（④-22 · E-1甲 2026-09-30 同批所改·原逐字）：「`embedding.vector` **只在多珠主支**
      //   产生（`consolidation/coreChain.js:632`）」与「（`coreChain.js:526-551` 的返回体无 `auraField`）」
      //   ——甲落地后这**两句已成假**（退化支现在**会**调 `getEmbedding`·成功即写 `auraField`），故如实改写（⑱）。
      const auraField = this._buildSceneAuraField(scene);

      // ⑤-0 2026-08-09 P0：场域应象按辰去重（雷定音 2026-08-09——应象记录日内造访角色数，
      // 不必每辰详细记录；日凝练负责聚合该日造访清单）。
      // 同 saveId + 同场景（上达后落点）+ 同游戏辰（year/month/day/hour）+ event_trigger 已存在则跳过。
      // 放此处（而非调用方）：sceneId 已是上达后的最终落点，与落库字段一致，查询可命中。
      if (eventType === 'event_trigger' && spacetime && spacetime.hour != null) {
        try {
          const existingTrigger = await models.ChronicleV2.findOne({
            gameId,
            saveId,
            ownerType: 'scene',
            ownerId: sceneId,
            eventType: 'event_trigger',
            'spacetime.year': spacetime.year,
            'spacetime.month': spacetime.month,
            'spacetime.day': spacetime.day,
            'spacetime.hour': spacetime.hour
          }).lean();
          if (existingTrigger) {
            Logger.debug(`[SceneBead] ${sceneId} 该辰已有场域应象珠，跳过（按辰去重）: ${spacetime.year}-${spacetime.month}-${spacetime.day} 辰${spacetime.hour}`);
            return null;
          }
        } catch (dedupErr) {
          // 去重查询失败不阻断写入（放行，保持既有行为）
          Logger.warn('[SceneBead] 场域应象按辰去重查询失败（放行写入）:', dedupErr.message);
        }
      }

      // ⑤ 写入 ChronicleV2 珠子
      const bead = await this.record({
        gameId,
        saveId,
        ownerType: 'scene',
        ownerId: sceneId,
        eventType,
        summary,
        spacetime: { ...spacetime, sceneId },
        sceneId,
        yaoProfile: sceneYaoProfile,
        auraField,
        sceneAnchor: {
          sceneId: scene.sceneId || sceneId,
          sceneName: scene.sceneName || sceneId,
          depth: scene.depth || scenePath.getSceneDepth(scene)
        },
        metadata: {
          ...metadata,
          sceneDepth: scenePath.getSceneDepth(scene),
          isMinimalUnit: isMinUnit
        },
        authorLocked,
        userId
      });

      Logger.info(`[SceneBead] 场景珠子已写入: ${sceneId}, eventType=${eventType}, entryId=${bead.entryId}`);
      return bead;
    } catch (err) {
      Logger.error('[ChronicleService.recordSceneEvent] 记录场景事件失败:', err.message);
      throw err;
    }
  }

  /** 投影只保留可 JSON 往返的事实，不带 Mongoose 私有字段。 */
  static _sceneXiangClone(value) {
    if (value === undefined || value === null) return null;
    try { return JSON.parse(JSON.stringify(value)); } catch (_) { return null; }
  }

  /**
   * P1-SCENE：签到簿事件的事实投影。卦只认源珠冻结 profile，不读当前 Scene 补历史。
   * triggerCharacter 采用与正文查询一致的“键存在”口径（null 也算签到簿）。
   */
  static _sceneXiangEvent(bead) {
    const b = bead && typeof bead.toObject === 'function'
      ? bead.toObject({ minimize: false })
      : (bead || {});
    const missing = [];
    const entryId = b.entryId || null;
    const source = b.source || b.metadata?._source || null;
    const hexagram = b.yaoProfile?.hexagram || null;
    if (!entryId) missing.push('eventEntryId');
    if (!source) missing.push('eventSource');
    if (!hexagram) missing.push('eventHexagram');

    const spacetime = this._sceneXiangClone(b.spacetime);
    if (!spacetime || typeof spacetime !== 'object') {
      missing.push('eventAsOf');
    } else {
      for (const key of ['year', 'month', 'day', 'hour']) {
        if (spacetime[key] === undefined || spacetime[key] === null || spacetime[key] === '') {
          missing.push(`eventAsOf.${key}`);
        }
      }
    }
    return {
      entryId,
      source,
      eventType: b.eventType || null,
      sceneId: b.spacetime?.sceneId || b.sceneId || null,
      hexagram,
      profileSource: hexagram ? 'bead.yaoProfile.hexagram' : null,
      profileBasis: 'frozen-event',
      bodySelected: false,
      bodyExclusion: 'metadata.triggerCharacter',
      asOf: spacetime ? { at: spacetime, timeBasis: 'event' } : null,
      missing,
      links: {
        sourceEntryId: entryId,
        register: 'metadata.visitRegister.sourceBeads',
        via: []
      }
    };
  }

  /**
   * 汇总本层签到簿与源珠已经携带的投影；同一 entryId 只计一次，已上达者保有完整 via 链。
   * 无签到证据且无断链证据时返回 null，保证普通叙事正文阴性。
   */
  static _buildSceneXiangEvidence({ scene, visitBeads = [], sourceBeads = [], readMissing = [] } = {}) {
    const byId = new Map();
    const order = [];
    const structuralMissing = new Set(readMissing);
    const add = (event) => {
      if (!event) return;
      const key = event.entryId || `missing-entry:${order.length}`;
      if (byId.has(key)) return;  // 已承证据优先：保留 via，不被本层名册重复计数
      byId.set(key, event);
      order.push(key);
    };

    for (const source of (sourceBeads || [])) {
      const s = source && typeof source.toObject === 'function'
        ? source.toObject({ minimize: false })
        : (source || {});
      const carried = s.metadata?.sceneXiangEvidence;
      const via = {
        source: s.source || null,
        entryId: s.entryId || null,
        asOf: this._sceneXiangClone(s.spacetime),
        timeBasis: 'source-window',
        layer: s.layer ?? null
      };
      if (carried && Array.isArray(carried.events)) {
        for (const raw of carried.events) {
          const event = this._sceneXiangClone(raw);
          if (!event) continue;
          const previousVia = Array.isArray(event.links?.via) ? event.links.via : [];
          event.links = {
            ...(event.links || {}),
            sourceEntryId: event.entryId || event.links?.sourceEntryId || null,
            register: event.links?.register || 'metadata.visitRegister.sourceBeads',
            via: [via, ...previousVia]
          };
          add(event);
        }
      } else if (Array.isArray(s.metadata?.visitRegister?.sourceBeads) && s.metadata.visitRegister.sourceBeads.length) {
        structuralMissing.add(`viaEvidence:${s.entryId || 'unknown'}`);
      }
    }

    for (const bead of (visitBeads || [])) {
      const metadata = bead?.metadata || {};
      if (!Object.prototype.hasOwnProperty.call(metadata, 'triggerCharacter')) continue;
      add(this._sceneXiangEvent(bead));
    }

    const events = order.map(key => byId.get(key));
    if (!events.length && structuralMissing.size === 0) return null;

    const missing = new Set(structuralMissing);
    for (const event of events) for (const code of (event.missing || [])) missing.add(code);
    const sceneHexagram = typeof scene?.hexagram === 'string'
      ? (scene.hexagram || null)
      : (scene?.hexagram?.name || null);
    if (!sceneHexagram) missing.add('sceneHexagram');

    const hexagramDistribution = {};
    for (const event of events) {
      if (!event.hexagram) continue;
      hexagramDistribution[event.hexagram] = (hexagramDistribution[event.hexagram] || 0) + 1;
    }
    const dominantHexagram = Object.entries(hexagramDistribution)
      .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0], 'zh-CN'))[0]?.[0] || null;

    return {
      scene: {
        sceneId: scene?.sceneId || null,
        hexagram: sceneHexagram,
        source: 'Scene.hexagram.name@queue',
        timeBasis: 'production-current'
      },
      projection: {
        status: events.length ? 'projected' : 'evidence-not-carried',
        bodyPoolExcluded: 'metadata.triggerCharacter',
        manifestField: 'beadManifest.aura.hexagram',
        dominantHexagram,
        hexagramDistribution
      },
      events,
      missing: [...missing],
      links: {
        sourceEntryIds: events.map(event => event.entryId).filter(Boolean),
        manifestField: 'beadManifest.aura.hexagram'
      }
    };
  }

  /**
   * 构建场景的 yaoProfile（Task-SCENE-01 新增；Task-1.4 迁移至 YaoProfileBuilder）
   * 从场景的先天卦象（hexagram）推导完整的象数侧写
   *
   * @param {Object} scene - SceneModel 对象
   * @returns {Object|undefined} yaoProfile 对象
   */
  static async _buildSceneYaoProfile(scene) {
    const profile = YaoProfileBuilder.fromScene(scene);
    // 保持原有返回约定：无法构建时返回 undefined（而非空对象）
    return profile && profile.hexagram ? profile : undefined;
  }

  /**
   * 构建场景的轻量 auraField（Task-SCENE-01 新增）
   * 仅从六观（sixViews）提取氛围签名，不生成 Embedding
   *
   * @param {Object} scene - SceneModel 对象
   * @returns {Object|undefined} auraField 对象（仅 auraSignature）
   */
  static _buildSceneAuraField(scene) {
    if (!scene) return undefined;

    const sixViews = scene.sixViews || [];
    const auraSignature = {};

    // 六观维度 → auraSignature 维度 的简单映射
    const viewMap = {
      '地底': { space: '地下' },
      '地表': { space: '开阔' },
      '人境': { space: '半开' },
      '天际': { space: '开阔' },
      '灵脉': { space: '封闭' },
      '虚空': { space: '开阔' }
    };

    for (const view of sixViews) {
      const mapping = viewMap[view.dimension];
      if (mapping) {
        Object.assign(auraSignature, mapping);
      }
    }

    // 默认兜底
    if (!auraSignature.space) auraSignature.space = '半开';
    if (!auraSignature.temperature) auraSignature.temperature = '温';
    if (!auraSignature.danger) auraSignature.danger = '安';
    if (!auraSignature.light) auraSignature.light = '明';
    if (!auraSignature.sound) auraSignature.sound = '静';
    if (!auraSignature.touch) auraSignature.touch = '润';

    return { auraSignature };
  }

  /**
   * 记录应物映照珠子（Reflection）
   * 应物的统一写入入口。应物是"不会说话的角色"，不占用 dialogue()，只占用 reflect()。
   *
   * @param {Object} data
   * @param {Object} data.objectAnchor - 应物锚点 { objectId, objectName, hexagram, element }
   * @param {Object} data.reflection - 映照内容
   * @param {String} data.linkedExperienceId - 双向链接的 experience 珠子 ID
   * @param {Object} data.spacetime - 皇极时空坐标
   * @param {String} data.gameId - 游戏 ID
   * @param {String} data.saveId - 存档 ID
   * @param {String} data.userId - 用户 ID（可选）
   * @param {String} data.source - 来源：'ai' | 'system'（默认 'ai'）
   * @param {Object} [data.metadata] - 可选元数据；仅在调用方提供时附入原 reflection 珠
   * @returns {Object|null} 创建的 ChronicleV2 珠子或 null
   */
  static async recordReflection(data) {
    try {
      if (!data.objectAnchor || !data.objectAnchor.objectId || !data.objectAnchor.objectName) {
        Logger.warn('[ChronicleService.recordReflection] objectAnchor 缺失必要字段');
        return null;
      }
      if (!data.reflection || !data.reflection.observerType || !data.reflection.observerId || !data.reflection.perceivedImagery) {
        Logger.warn('[ChronicleService.recordReflection] reflection 缺失必要字段');
        return null;
      }
      if (!data.spacetime || !data.gameId || !data.saveId) {
        Logger.warn('[ChronicleService.recordReflection] spacetime、gameId 或 saveId 缺失');
        return null;
      }

      const beadData = {
        eventType: 'reflection',
        ownerType: 'object',
        ownerId: data.objectAnchor.objectId,
        // ★N-3 源①（2026-11-13）：涉事人锚透传（易主映照的旧主/新主——写侧锚为将来"在场亲历者知"铺轨）
        eventActorIds: Array.isArray(data.eventActorIds) ? data.eventActorIds : [],
        gameId: data.gameId,
        saveId: data.saveId,
        userId: data.userId || undefined,
        layer: 1,
        layerType: 'hour',
        spacetime: data.spacetime,
        summary: data.reflection.perceivedImagery,
        narrativeDensity: 'flesh',
        source: data.source || 'ai',
        schemaVersion: 2,
        objectAnchor: {
          objectId: data.objectAnchor.objectId,
          objectName: data.objectAnchor.objectName,
          hexagram: data.objectAnchor.hexagram || '',
          element: data.objectAnchor.element || ''
        },
        // Phase 1: 应物映照写入时自动构建 yaoProfile
        yaoProfile: (() => {
          try {
            const YaoProfileBuilder = require('./yaoProfileBuilder');
            return YaoProfileBuilder.fromObject({
              congenital: {
                hexagram: { name: data.objectAnchor.hexagram || '' }
              }
            });
          } catch (e) {
            Logger.warn('[ChronicleService.recordReflection] yaoProfile 构建失败:', e.message);
            return undefined;
          }
        })(),
        reflection: {
          observerType: data.reflection.observerType,
          observerId: data.reflection.observerId,
          observerHexagram: data.reflection.observerHexagram || '',
          observerMood: data.reflection.observerMood || '',
          sceneId: data.reflection.sceneId || '',
          celestialTrigram: data.reflection.celestialTrigram || '',
          perceivedHexagram: data.reflection.perceivedHexagram || '',
          perceivedImagery: data.reflection.perceivedImagery,
          stateTransition: data.reflection.stateTransition || null
        },
        linkedExperienceId: data.linkedExperienceId || null,
        experienceMeta: {
          impactScore: data.reflection.stateTransition ? 0.5 : 0.3,
          isCoreMoment: false,
          isManual: false
        },
        ...(data.metadata !== undefined ? { metadata: data.metadata } : {})
      };

      const created = await this.record(beadData);
      if (created && created.entryId) {
        Logger.debug(`[ChronicleService.recordReflection] 应物映照已记录: ${created.entryId}`);
      }
      return created;
    } catch (err) {
      Logger.error('[ChronicleService.recordReflection] 记录应物映照失败:', err.message);
      throw err;
    }
  }
  /**
   * 记录世界事件珠子（Phase B-1 新增）
   * @param {Object} params
   * @param {String} params.gameId - 游戏ID（必填）
   * @param {String} params.saveId - 存档ID（必填）
   * @param {String} params.type - 事件类型（必填）: celestial_change/qi_tide/faction_change/catastrophe/world_event/silence
   * @param {String} params.summary - 叙事摘要（必填）
   * @param {Object} [params.narrativeContext] - 叙事上下文（可选）
   * @param {Object} [params.worldState] - 世界状态快照（可选）
   * @param {Object} [params.celestial] - 天象数据（可选）
   * @param {Object} [params.spacetime] - 皇极时空坐标（可选，未传入时从worldState推导）
   * @param {String} [params.userId] - 用户ID（可选）
   * @param {String|null} [params.flesh] - 内部真实正文投影（可选；不开新 HTTP 作者字段）
   * @param {String} [params.entryId] - P0-A4 内部 prepared id（不开放 HTTP）
   * @param {Object} [params.yaoProfile] - P0-A4 已准备的 partial profile（显式 undefined 不另造空壳）
   * @param {String} [params.source='author'] - 来源: 'author'|'system'
   * @param {Boolean} [params.authorLocked=true] - 作者锁定（默认true，防止凝练覆盖）
   * @param {Object} [options] - 内部写入选项
   * @param {mongoose.ClientSession} [options.session] - 原批调用已有 session 时沿用
   * @returns {Object|null} 创建的 ChronicleV2 珠子
   */
  static async recordWorldEvent(params, options = {}) {
    try {
      const session = options.session || null;
      // 1. 校验必填字段
      if (!params.gameId || !params.saveId || !params.type || !params.summary) {
        Logger.warn('[ChronicleService.recordWorldEvent] 必填字段缺失: gameId, saveId, type, summary 均为必填');
        return null;
      }

      // 1.5 gameId 单一来源校验：必须等于 save.gameId，防止 dhjq1 等硬编码导致数据不一致
      let saveQuery = models.UserSave.findById(params.saveId);
      if (session) saveQuery = saveQuery.session(session);
      const saveRecord = await saveQuery.lean();
      if (saveRecord && saveRecord.gameId && saveRecord.gameId !== params.gameId) {
        Logger.error(`[ChronicleService.recordWorldEvent] gameId 不一致: 请求=${params.gameId}, 存档真实=${saveRecord.gameId}`);
        throw new Error(`gameId mismatch: 请求参数 ${params.gameId} 与存档 ${params.saveId} 的真实 gameId ${saveRecord.gameId} 不一致`);
      }

      // 2. 构造时空坐标
      let spacetime = params.spacetime;
      if (!spacetime && params.worldState?.gameTime) {
        const gt = params.worldState.gameTime;
        spacetime = {
          year: gt.year,
          month: gt.month,
          day: gt.day,
          hour: gt.hour,
          elapsedHours: gt.elapsedHours || 0
        };
      }
      if (!spacetime) {
        Logger.warn('[ChronicleService.recordWorldEvent] spacetime 缺失且无法从 worldState 推导');
        return null;
      }

      // 3. 构建 metadata
      // B3-SEVERITY-FIX-20260611: 统一 severity 值域，'normal' 映射为 'minor'
      // 原因：B3 凝练引擎的 severity 排序体系仅支持 minor/major/cataclysmic
      // 兼容：存量 'normal' 数据在 consolidateWorld() 中会被视为 'minor'
      const rawSeverity = params.narrativeContext?.severity || 'minor';
      const normalizedSeverity = rawSeverity === 'normal' ? 'minor' : rawSeverity;
      const metadata = {
        // 观外 P3 边界修复（R2）：合并调用方 metadata——降级/遗留路径的心跳珠
        // 携带 _factionChange/_factionTrigger/_factionName/_qiConcentration，
        // 此前被整体丢弃导致势力月珠聚合与世界日降级聚合漏素材。
        // 显式字段后写覆盖同名键（_worldEvent/_source/_severity 权威归本函数）。
        ...(params.metadata || {}),
        _worldEvent: true,
        _source: params.source || 'author',
        _severity: normalizedSeverity,
        ...params.narrativeContext
      };

      // 4. 构建 yaoProfile
      const hasPreparedYaoProfile = Object.prototype.hasOwnProperty.call(params, 'yaoProfile');
      let yaoProfile;
      if (hasPreparedYaoProfile) {
        yaoProfile = params.yaoProfile;
      } else {
        try {
          if (params.celestial?.composite?.hexagram) {
            yaoProfile = YaoProfileBuilder.fromWorld(params.worldState, {
              hexName: params.celestial.composite.hexagram
            });
          } else {
            yaoProfile = YaoProfileBuilder.createEmpty('world');
          }
        } catch (e) {
          Logger.warn('[ChronicleService.recordWorldEvent] 卦象推导失败，使用空卦:', e.message);
          yaoProfile = YaoProfileBuilder.createEmpty('world');
        }
      }

      // 5. 构建 beadData（强制字段不可覆盖）
      const beadData = {
        ...(params.entryId ? { entryId: params.entryId } : {}),
        eventType: params.type,
        ownerType: 'world',        // 强制
        ownerId: 'world',          // 强制
        gameId: params.gameId,
        saveId: params.saveId,
        userId: params.userId || undefined,
        layer: 1,
        layerType: 'hour',
        spacetime,
        summary: params.summary,
        flesh: params.flesh,
        narrativeDensity: 'skeleton',
        source: params.source || 'author',
        authorLocked: params.authorLocked !== false,
        schemaVersion: 2,
        yaoProfile,
        metadata,
        celestial: params.celestial || undefined
      };
      if (hasPreparedYaoProfile && typeof yaoProfile === 'undefined') {
        Object.defineProperty(beadData, '__preserveMissingYaoProfile', { value: true, enumerable: false });
      }

      // 6. 调用通用写入入口（自动触发 _scheduleCondensation）
      const bead = await this.record(beadData, { session });

      if (bead && bead.entryId) {
        Logger.info(`[WorldBead] 世界珠子已写入: eventType=${params.type}, entryId=${bead.entryId}, source=${params.source || 'author'}`);
        this._triggerWorldEventRelation(bead, params.userId);
      }
      return bead;
    } catch (err) {
      // gameId 不一致属于契约错误，必须抛出，禁止静默吞掉
      if (err.message && err.message.includes('gameId mismatch')) {
        throw err;
      }
      Logger.error('[ChronicleService.recordWorldEvent] 世界事件记录失败:', err.message);
      throw err;
    }
  }
}

module.exports = ChronicleService;
