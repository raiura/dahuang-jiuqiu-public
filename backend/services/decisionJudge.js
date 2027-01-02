/**
 * decisionJudge —— 决断「判定器」（★★P3a · **离线·不写库**）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 缘起：`TD-20260921-DECISION-P3_AI决断判定_施工令.md`（雷 2026-09-21「可以按你的推荐来。做好侦查和埋点」）
 *
 * ★★ 本文件只回答「**怎么改**」，**不回答「要不要改」** —— 后者由「变」决定
 *    （第二组守恒律：`只有经爻变，主观才合法出为行`·`会典/观外珠子系统架构` §1.5）。
 *
 * ── 输入：学独白珠的**思路**（`SubjectiveSensingService._buildPrompt`·不抄内容）──────
 *   ① 身份卡全量        ② ★这次变本身 + 造成它的那颗珠      ③ 记忆长廊（同链裁剪）
 *   ④ 她的来路（潜龙珠） ⑤ 触发变的对话原文（因果链不能断）  ⑥ ★此刻处境锚（12 辰 + 场景 + 在场 + 现行日程）
 *   ⑦ 非全知约束
 *
 * ── 埋点（★双侧·条件针·无态不记）────────────────────────────────────────
 *   · **生产针** `决断-判定`：产出了才记（角色/依据珠/时辰/范围/耗时/降级）
 *   · **消费针** `决断-判定-被消费`：由调用方（CLI / P3b）记「谁用了这条判定」
 *   · ★**全文台账**：`backend/logs/decision-judge.log`（JSONL·prompt 摘要 + 输出 + ok/degraded/耗时）
 *     —— 与独白链同族（`subjective-prompts.log`）：**没有埋点的实测 = 盲测**
 *
 * ── 纪律 ─────────────────────────────────────────────────────────────────
 *   · ★**零写库**（本文件不 import 任何写口；写由 P2 的 `decisionScheduleWriter` 负责·判例㉑ 单入口）
 *   · ★**输出校验复用 `previewDecision`**（三闸单一来源·不另写一套）
 *   · ★**不许喂数值**（`favor`/`trust` 不得出现在 prompt 或输入摘要里·去数值化宪章 §2.3）
 *   · ★**中文名走异步 `resolve`**（`resolveSync` 冷缓存会回退「某处」·2026-09-21 实测老问题）
 * ═══════════════════════════════════════════════════════════════════════════
 */

'use strict';

const fs = require('fs');
const path = require('path');
const Logger = require('../utils/logger');
const ScheduleService = require('./scheduleService');
const SceneNameResolver = require('./sceneNameResolver');
const { UserSave, CharacterSchedule } = require('../models');
const { previewDecision } = require('./decisionScheduleWriter');
const { findYaoChangeByBead, beadIdOf } = require('./decisionTrace');
const HoutianStateEngine = require('./houtianStateEngine');

/** ★一天 12 个时辰（雷：一天只有 12 个时辰·反而好处理） */
const HOURS_PER_DAY = 12;
/**
 * ★时辰名 —— **照既有口径**（②-3「一处概念一个名」·2026-09-21 自纠）：
 *   与 `public/js/modules/scene-renderer.js:24` `HOUR_NAMES` / `dialogue-service.js:26` /
 *   `scene-editor/props-renderer.js:837` **同一套十二地支名**。
 *   ★曾自造「子夜/凌晨/破晓…」第三套名 ⇒ **已撤**（AI 若用我的标签写 reason，会与游戏里的"子时/丑时"对不上）。
 */
// ★★2026-09-21 收编（边界暗卫 B8）：本表原为**第 5 份硬编码十二时辰名** ⇒ 改为引用**唯一来源**。
//   ★保留本地标识符 `HOUR_LABEL`（下游 `:138`/`:189` 与 `:366` 的导出不动 ⇒ **零调用点改动**）。
const HOUR_LABEL = require('../utils/hour-name').HOUR_NAMES;
/** 全文台账（JSONL·与独白链同族） */
const LOG_FILE = path.join(__dirname, '..', 'logs', 'decision-judge.log');

/** ★可注入的 AI 调用缝（测试用它 mock·`api` 晚绑定同 P2 的写法） */
async function _callModelDefault(prompt, options) {
  const ModelProvider = require('./modelProvider');
  return ModelProvider.condense(prompt, options);
}
const api = { _callModel: _callModelDefault };

// ── 台账（JSONL·失败静默·埋点永不阻塞主链）──────────────────────────────────
function _logCheckpoint(entry) {
  try {
    const f = require('../utils/logPath').logFilePath('decision-judge.log'); // 支持 DAHUANG_LOG_DIR 干净目录
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n', 'utf8');
  } catch (_) { /* 静默 */ }
}
function _probe(point, msg) {
  try {
    const { probe } = require('../utils/probeLogger');
    if (typeof probe === 'function') probe(point, msg);
  } catch (_) { /* 静默 */ }
}

// ── 只读取材料 ──────────────────────────────────────────────────────────────
/** ★净化"珠摘要"（2026-09-21 实测所见：部分珠的 summary 是**半截 JSON**）
 *   —— ①剥 JSON 壳取可读字段（present/…）②压掉换行 ③截断（省 token 也不误导） */
function _cleanSummary(raw, cap = 180) {
  let s = String(raw || '').trim();
  if (!s) return '';
  // ★含 JSON 壳（可能前面还挂着"银蕊此刻："这类前缀 ⇒ 不能只判 startsWith('{')）
  const braceIdx = s.indexOf('{');
  if (braceIdx >= 0) {
    const prefix = s.slice(0, braceIdx).trim();
    const tail = s.slice(braceIdx);
    let inner = '';
    try {
      const o = JSON.parse(tail);
      inner = String(o.present || o.summary || o.text || o.say || '').trim();
    } catch (_) {
      // 半截 JSON（解析不了）：抓 "present":"…" 的值
      const m = tail.match(/"(?:present|summary|text|say)"\s*:\s*"([\s\S]*?)"\s*(?:,|})/);
      inner = m ? m[1] : '';
    }
    s = inner ? ((prefix ? prefix + ' ' : '') + inner) : (prefix || s);   // 取不到 ⇒ 丢掉 JSON 壳
  }
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > cap ? s.slice(0, cap) + '…' : s;
}

function _chState(saveData, cid) {
  const cs = saveData?.characterStates;
  if (!cs) return null;
  if (typeof cs.get === 'function') return cs.get(String(cid)) || null;
  return cs[String(cid)] || null;
}

/**
 * ★只读收集「给 AI 的材料」（★不含任何数值·非全知）
 * @returns {Object} inputs（可打印核对·可存档）
 */
async function collectInputs({ gameId, saveId, characterId, beadId, changedYao = [], level = '', playerMessage = '', recentBeadLimit = 6 } = {}) {
  if (!gameId || !saveId || !characterId) throw new Error('collectInputs：缺 gameId/saveId/characterId');

  const save = await UserSave.findById(saveId).select('data userId').lean();
  if (!save) throw new Error('collectInputs：存档不存在');
  const saveData = save.data || {};
  const gt = saveData.worldState?.gameTime || null;
  const hour = gt?.hour ?? 0;
  const st = _chState(saveData, characterId) || {};

  // ★这场「变」：从该角色的 yaoHistory 里按 beadId 取（真库口径 beadId）
  // ★★2026-10-26（判官层甲·雷裁）：无珠时按 **level + 最近一条** 取（复核路的"来路"是变本身，不是珠）
  let yaoChange = beadId ? findYaoChangeByBead(saveData, characterId, beadId) : null;
  if (!yaoChange && !beadId && (changedYao.length > 0 || level)) {
    // ★无珠复核路：从 yaoHistory 找最近一条（按 level 匹配，取最新的）
    const hist = (st.yaoHistory || []);
    for (let i = hist.length - 1; i >= 0; i--) {
      const h = hist[i];
      if (h && (!level || h.level === level) && Array.isArray(h.changedYao) && h.changedYao.length > 0) {
        yaoChange = { ...h, beadId: '' };   // ★无珠 ⇒ 但**有变**（复核路的来路 = 变本身）
        break;
      }
    }
  }

  // 造成它的那颗珠（只取展示面字段：summary/flesh 摘要 + 时空 + 参与者）
  let triggerBead = null;
  if (beadId) {
    const { ChronicleV2 } = require('../models');
    triggerBead = await ChronicleV2.findOne({ entryId: beadId })
      .select('entryId beadType summary flesh spacetime participants ownerType ownerId')
      .lean();
  }

  // 她现行的日程（12 辰全表·★只读·老口径=不传 yaoChange，看她"原本"的规律）
  const nowSchedule = [];
  for (let h = 0; h < HOURS_PER_DAY; h++) {
    const r = await ScheduleService.querySchedule({
      characterId, gameId, saveId, gameTime: gt ? { ...gt, hour: h } : null, playerContext: {}, activeEvents: []
    });
    nowSchedule.push({
      hour: h, label: HOUR_LABEL[h],
      sceneId: r.location || '', activity: r.activity || '', source: r.source
    });
  }
  // 中文名★异步解析（不许 resolveSync·见文件头纪律）
  const sceneNameCache = new Map();
  for (const s of nowSchedule) {
    if (!s.sceneId) continue;
    if (!sceneNameCache.has(s.sceneId)) {
      sceneNameCache.set(s.sceneId, await SceneNameResolver.resolve(gameId, s.sceneId));
    }
    s.sceneName = sceneNameCache.get(s.sceneId);
  }
  const playerSceneId = saveData.worldState?.currentLocation || '';
  const playerSceneName = playerSceneId
    ? (sceneNameCache.get(playerSceneId) || await SceneNameResolver.resolve(gameId, playerSceneId))
    : '';
  // ★★TD-20261117-POSTIME（丙·留痕补全）：**她的"决策时场景"快照**。
  //   病：`decisionAutoWire` 一直传 `fromSceneId: judgeRes.inputs?.sceneId`，而 inputs **从来没有 `sceneId` 键**
  //       ⇒ `fromSceneId` 恒 undefined ⇒ `messageMeta.fromSceneId` 一直空（`trace`/留痕信道缺场景·
  //         同场景闸也只能读**实时位置**）。⇒ 在此**显式给出决策时快照**（本辰日程所在场景）。
  //   ★语义：这是"她**决定说话那一刻**在哪"，与实时位置（可能已被同批位移改写）**不是同一件事**——
  //     两值同时留着，才能在日志里对照出"同辰瞬移"（丙案只留痕，不改判据；甲案候定音）。
  const herSceneId = String((nowSchedule[hour] && nowSchedule[hour].sceneId) || '');

  // ★★2026-11-27（TD-20261127-POSNARR · F-49 · 雷定甲案·只读判面）：**她此刻实际所在**（第三个时间切片）
  //   病（3516 真机 §六）：三封回信写"行辕廊下"，而她实际与决断都在销魂蚀骨楼——
  //     判面此前只有【本辰日程】位置（`herSceneId`）⇒ AI 把"日程该在哪"当成"她此刻在那儿" ⇒ 现在时位置断言。
  //   源：**与同场景闸/到达门同一权威** `characterPositionAuthority.resolveNpcFromScene`
  //     （①位移 → ②行动到达 → ③日程解算 → ④fallback）· `purpose:'decision'` 用决策链超时；
  //     ★fallback = `herSceneId`（权威内部日程也取不到时回落本辰日程快照 ⇒ 与旧判面同值，不倒退）。
  //   ★★语义铁律（对账 §二 / 令 §三甲案）：
  //     · 这**只是输入切片** —— **不许**写回 `herSceneId`、**不许**充当 `fromSceneId`
  //       （POSTIME 丙的"决策时快照"语义不动；`fromSceneId` 仍由 `herSceneId` 供值）。
  //     · **只读**：不写库、不改任何判据（发送顺序/同场景闸/到达门/同辰上限一律不碰）。
  //   ★降级不阻塞：取数异常 ⇒ `herActualSceneId=''` ⇒ prompt 该行不出、判面退回旧行为（绝不猜）。
  //   散名：并入 `sceneNameCache` 复用同一解析口（禁裸 id/拼音进 prompt）。
  let herActualSceneId = '';
  let herActualSceneName = '';
  try {
    if (gt) {
      const PA = require('./characterPositionAuthority');
      herActualSceneId = String(await PA.resolveNpcFromScene({
        saveData, characterId, gameId, saveId, gameTime: gt,
        fallback: herSceneId || '', purpose: 'decision'
      }) || '');
      if (herActualSceneId) {
        if (!sceneNameCache.has(herActualSceneId)) {
          sceneNameCache.set(herActualSceneId, await SceneNameResolver.resolve(gameId, herActualSceneId));
        }
        herActualSceneName = String(sceneNameCache.get(herActualSceneId) || '');
      }
    }
  } catch (e) {
    herActualSceneId = '';
    herActualSceneName = '';
    Logger.warn('[DecisionJudge] 实际位置取数降级（不阻塞·【她此刻实际所在】不出）:', e.message);
  }

  // ★★TD-20261124-NPCTRAVEL-S2 件①（定音 Q3）：**决策面拿到"到她那儿几辰"**。
  //   病：她此前只能凭叙事直觉说"未时/这就来"——判面根本没有距离（只有对话/感知面有【到你那】）。
  //   源：**唯一距离权威** `SceneTopologyService.resolveMoveCost`（会典 74 第七条 0/1/12/360）+ `costText`。
  //   ★边界：只出"辰数/档位词"，**不出 sceneId、不出拼音**；同场景/不可解析 ⇒ 不出这段。
  let spatialToPlayer = null;
  try {
    if (herSceneId && playerSceneId && String(herSceneId) !== String(playerSceneId)) {
      const STS = require('./sceneTopologyService');
      const cost = await STS.resolveMoveCost(herSceneId, playerSceneId, { gameId, silent: true });
      const text = STS.costText(cost);
      if (cost != null && text) spatialToPlayer = { cost: Number(cost), text: String(text) };
    }
  } catch (_) { spatialToPlayer = null; }

  // ★★TD-20261124-NPCTRAVEL-S2c（雷 2026-11-24「决断不能无根，而经历和历史和珠子才是根」）：
  //   **把当日传音往来接进判面**——复用 `voiceWorkingMemory` 同一 builder（不改其内部设计），
  //   只多接一处消费。病（真机）：判官只拿得到"当前这一句" ⇒ 她每次都像第一次收到 ⇒
  //   最省力的回应就是"我这就来"（逢信必来的结构性根）。
  //   ★无往来 ⇒ null ⇒ prompt 不写空壳；取数失败 ⇒ null + 探针（降级必留痕）。
  let voiceRecent = null;
  try {
    const WM = require('./voiceWorkingMemory');
    const wm = await WM.buildVoiceWorkingMemory({ saveId, characterId, gameTime: gt, face: '决断' });
    if (wm && wm.count > 0) {
      voiceRecent = { text: `${wm.section}\n${(wm.lines || []).join('\n')}`, count: wm.count };
    }
    try {
      require('../utils/probeLogger').probe('决断-传音往来', `角色=${characterId} 行数=${wm ? wm.count : 0} 档=${String(saveId).slice(-8)}`);
    } catch (_) { /* 埋点静默 */ }
  } catch (e) {
    voiceRecent = null;
    try {
      require('../utils/probeLogger').probe('决断-传音往来', `降级（取数失败 ⇒ 不注入）角色=${characterId} 因=${String((e && e.message) || '').slice(0, 60)}`);
    } catch (_) { /* 埋点静默 */ }
  }

  // ★★T5 读账（`TD-20260923-MAINLINE-A §8.4-1` · 件①「接线半步」）：**只读**六爻净势
  //   · 逐爻口径 = `_accumulatedForce(dh, { yao, cursor: forceCursor[yao], nowDay })`
  //     ⇒ 按爻结清（覆盖过的爻势清零）· 只算本爻账 · 按日衰减（引擎纯函数·本处**不写库**）
  //   · `nowDay` = **当前游戏日**（`gameDayOf(gt)`）；★取不到 ⇒ 不衰减并如实计入 `undated`
  //     （★风险登记 §六-1：`nowDay` 缺 ⇒ `factor=1` **永不衰减** ⇒ 进 prompt 的"势"可能虚高）
  //   · ★本键**只读**：不改 `houtian`、不落库、不进任何回包（见 `会典86 §九` 负事实）
  const forceLines = HoutianStateEngine.readYaoForces(st.houtian || null, {
    nowDay: HoutianStateEngine.gameDayOf(gt)
  });

  // 记忆长廊（裁剪：她最近 N 颗珠的 summary·只取她自己的）
  // ★TD-20261228-VOICE-TIMESEQ（P0-3）：改按游戏时间排序（原按现实 createdAt 会把日凝练珠与时辰珠交错成 5/7→5/6→5/7），
  //   并剔除 `eventType:'message'`（当日原话由【近日传音】承担、跨日由【往日传音】承担，防重复与无日期话题偏置）。
  const { ChronicleV2 } = require('../models');
  const recent = await ChronicleV2.find({ saveId, ownerType: 'character', ownerId: String(characterId), eventType: { $ne: 'message' } })
    .sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1, _id: -1 }).limit(recentBeadLimit)
    .select('entryId beadType summary spacetime').lean();

  // 身份卡（medium·★**照独白/感知链同一口径**：把存档级 houtian/yaoLastChange 合进角色再构建）
  //   ★2026-09-21 实测发现两处错并改正：①`buildIdentityCard(character, detailLevel)` 吃的是**角色文档**（不是 id 包）
  //   ②角色名要从 `Character` 取（存档级 characterStates 里没有名字 ⇒ 原来落到裸 ID·针文与 prompt 都受影响）
  let identityCard = '';
  let characterName = '';
  let cardCharacter = null;
  let decisionCharacter = null;
  try {
    const { Character } = require('../models');
    const character = await Character.findById(characterId).lean();
    decisionCharacter = character || null;
    characterName = character?.name || '';
    if (character) {
      cardCharacter = (st?.houtian || (Array.isArray(st?.yaoHistory) && st.yaoHistory.length))
        ? { ...character, houtian: st.houtian || undefined, yaoLastChange: Array.isArray(st.yaoHistory) && st.yaoHistory.length ? st.yaoHistory[st.yaoHistory.length - 1] : undefined }
        : character;
      const { buildIdentityCard } = require('./identityCardBuilder');
      identityCard = buildIdentityCard(cardCharacter, 'medium') || '';
    }
  } catch (e) {
    Logger.warn('[DecisionJudge] 身份卡降级（不阻塞）:', e.message);
  }

  // ★TD-20261228-VOICE-TIMESEQ（Q1 丙案·撤原珠听说旁路）：【她知道的】**只保留「亲见」（认出珠）并补时间标签**。
  //   ★只读：不新增写口、不改任何珠形；空则不出现（不写空壳段）。
  //   原「听说」直捞 `toId=她` 最近 6 条 L1 原珠（无时间窗/无到达门/渲染丢 when/不看 condensedTo），
  //   把 67 天前的「殿下也在行辕」当今日听说（3516 银蕊）。现整段撤除：
  //   当日听说归【近日传音】（WM·未改），跨日听说归【往日传音】（voiceDayDigest 日结）。
  let known = [];
  try {
    const { formatEventWhen } = require('./memoryGalleryFormatter');
    const recs = await ChronicleV2.find({
      saveId, ownerType: 'character', ownerId: String(characterId), source: 'recognition'
    }).sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1 }).limit(6).select('objectAnchor summary spacetime').lean();
    for (const r of recs) {
      const nm = (r.objectAnchor && r.objectAnchor.objectName) || '';
      if (nm) known.push({ what: nm, how: '亲见', when: r.spacetime || null, whenLabel: formatEventWhen(r.spacetime, gt) || '' });
    }
  } catch (e) {
    Logger.warn('[DecisionJudge] 已知素材读取降级（不阻塞）:', e.message);
  }

  // ★★S8 件乙取数：她此刻**手上在办的事**（同 owner 最晚启程的一条 active）。
  //   ★只读既有一处（`ActionQueryService.listActive`），不新造查询面；取不到 ⇒ null（不猜）。
  let herActiveAction = null;
  try {
    const { ActionQueryService } = require('./actionQueryService');
    const rows = await ActionQueryService.listActive({ saveId, ownerId: String(characterId) });
    const a = (rows || [])[0] || null;
    if (a) {
      const arrive = a.arriveChen == null ? null : Number(a.arriveChen);
      const nowChen = require('./characterPositionAuthority').chenIndex(gt);
      const tgt = (a.target && a.target.type)
        ? `${a.target.type === 'character' && a.target.id === 'player' ? '你' : String(a.target.type)}${String(a.target.name || a.target.id || '')}`
        : '-';
      herActiveAction = {
        actionId: String(a.actionId || ''),
        status: String(a.status || ''),
        kind: String(a.kind || ''),
        target: tgt,
        remainChen: (arrive != null && nowChen != null && arrive > nowChen) ? (arrive - nowChen) : null
      };
    }
  } catch (_) { herActiveAction = null; }

  // ★★F-49 留痕（只读探针·P4 对账用·失败静默·不新增写库）：
  //   一行对照三个时间切片 —— `实际`（位移/行动/日程权威）· `快照`（`herSceneId`=本辰日程/`fromSceneId` 源）· `玩家`（同场景闸源）。
  //   ★`同=` = **实际 vs 快照**（F-49 错位判据：回信若照快照写=错位）；任一侧取不到 ⇒ `-`（不知≠相同）。
  //   ★格式逐字：`角色= 实际=场景名/末段 快照=场景名/末段 玩家=场景名/末段 同=是|否|-`
  try {
    const _tailOf = (v) => String(v || '').split('/').filter(Boolean).pop() || '-';
    const _labelOf = (id, name) => (id ? `${name || '某处'}/${_tailOf(id)}` : '-');
    _probe('决策-时序',
      `角色=${characterName || characterId} `
      + `实际=${_labelOf(herActualSceneId, herActualSceneName)} `
      + `快照=${_labelOf(herSceneId, sceneNameCache.get(herSceneId))} `
      + `玩家=${_labelOf(playerSceneId, playerSceneName)} `
      + `同=${(herActualSceneId && herSceneId) ? (String(herActualSceneId) === String(herSceneId) ? '是' : '否') : '-'}`);
  } catch (_) { /* 埋点静默 */ }

  // ★★I4a：此刻处境锚的「气运」只读事实（condition·不是 gate）：
  //   复用 XiangshuField.read；有真实卦才读，缺失/抛错一律 null（fail-open·prompt 整行不出）。
  //   不读/不改 decisionAutoWire、judge 的 no-change gate、writer、触发或任何概率。
  function _readDecisionXiangshu() {
    if (!decisionCharacter || !gt) return null;
    try {
      const lines = st?.houtian?.manifestationBaseline?.lines;
      const stateHex = Array.isArray(lines) && lines.length === 6
        ? (HoutianStateEngine.nameFromLines(lines) || '') : '';
      const stateAcquired = st?.acquiredHexagram?.name || '';
      // D1-4：baseHex / basis / source 共用同一规范化 candidate 链；只记实际中标支，不按卦名反推。
      const normalizeCharacterData = require('../utils/normalizeCharacterData');
      const normalizedCharacter = normalizeCharacterData(decisionCharacter) || {};
      const baseCandidates = [
        { hex: normalizedCharacter.acquiredHexagram, basis: 'acquired', source: 'decisionJudge:character.acquiredHexagram' },
        { hex: normalizedCharacter.acquired?.currentHexagram, basis: 'acquired', source: 'decisionJudge:character.acquired.currentHexagram' },
        {
          hex: normalizedCharacter.congenital?.hexagram?.name,
          basis: 'natal',
          source: decisionCharacter?.congenital
            ? 'decisionJudge:character.congenital.hexagram.name'
            : 'decisionJudge:character.core.congenital.hexagram.name'
        }
      ];
      const baseCandidate = baseCandidates.find((candidate) => !!candidate.hex) || null;
      const baseHex = baseCandidate?.hex || '';
      let selectedBasis = null;
      let selectedSource = null;
      if (stateHex) {
        selectedBasis = 'houtian';
        selectedSource = 'decisionJudge:characterState.houtian.manifestationBaseline.lines';
      } else if (stateAcquired) {
        selectedBasis = 'acquired';
        selectedSource = 'decisionJudge:characterState.acquiredHexagram.name';
      } else if (baseCandidate) {
        selectedBasis = baseCandidate.basis;
        selectedSource = baseCandidate.source;
      }
      // fromCharacter OLDBUG4 后缺真卦不再伪造坎；这里仍先判候选，无真卦不读。
      if (!stateHex && !stateAcquired && !baseHex) return null;
      const YaoProfileBuilder = require('./yaoProfileBuilder');
      const xiangshuField = require('./xiangshuField');
      const profile = YaoProfileBuilder.fromCharacter(decisionCharacter, { charState: st });
      // I1c：静态本命展示（只展示，不判定）；优先 character.congenital.fiveElements，缺失时按本命卦纯推导。
      let identityDisplay = null;
      let identityBasis = null;
      const storedFive = xiangshuField.normalizeFiveElements(decisionCharacter?.congenital?.fiveElements);
      if (storedFive) {
        identityDisplay = { fiveElements: storedFive };
        identityBasis = 'congenital.fiveElements';
      }
      else if (decisionCharacter?.congenital?.hexagram?.name) {
        const derivedFive = xiangshuField.fiveElementsOfHexagram(decisionCharacter.congenital.hexagram.name);
        if (derivedFive) {
          identityDisplay = { fiveElements: derivedFive };
          identityBasis = 'derived:congenital.hexagram';
        }
      }
      const field = xiangshuField.read({
        profile,
        at: gt,
        source: selectedSource,
        identityDisplay,
        subjectRef: {
          kind: 'character',
          id: String(characterId),
          gameId: String(gameId),
          saveId: String(saveId)
        },
        basis: selectedBasis,
        timeBasis: 'production-current'
      });
      // 卦名候选 truthy 也可能不可解（self=null/missing）——此时按 fail-open 不出气运。
      if (!field || !field.self) return null;
      // I4a/I1c 可见探针（只 facts/展示，不参与判定）：真机实测用；无 true hex 时不打。
      const who = decisionCharacter?.name || characterId || '-';
      const hourText = field.timing?.hourElement || '-';
      const hourRel = field.timing?.hourRelation || '-';
      const season = field.timing?.seasonStrength?.level || '-';
      _probe('象数-决策', `角色=${who} 卦=${field.self.hexagram?.name || '-'}/${field.self.palaceElement || '-'} 时辰=${hourText}/${hourRel} 时令=${season} 缺=${field.missing?.length ? field.missing.join(',') : '-'} 源=${field.provenance?.source || '-'}`
        + ` subject=${JSON.stringify(field.labels?.subjectRef || null)} basis=${field.labels?.basis || '-'} timeBasis=${field.labels?.asOf?.timeBasis || '-'}`);
      if (field.identityDisplay?.fiveElements) {
        const f = field.identityDisplay.fiveElements;
        _probe('象数-身份', `角色=${who} 五行=金${f.metal} 木${f.wood} 水${f.water} 火${f.fire} 土${f.earth} 源=${identityBasis || 'caller-supplied'}`);
      }
      return field;
    } catch (e) {
      Logger.warn('[DecisionJudge] 气运锚取数降级（不阻塞）:', e.message);
      return null;
    }
  }
  const xiangshu = _readDecisionXiangshu();

  // ★TD-20261228-VOICE-TIMESEQ（P1-4）：跨日传音日结（复用唯一只读 builder `voiceDayDigest`·非当日近 8 日·无往来 ⇒ null）
  //   位置纪律：放在 `voiceRecent` 块（T9/T10 源码钉 900 字符切片）之外，不在本段直接 `ChronicleV2.find`。
  let voicePast = null;
  try {
    const D = require('./voiceDayDigest');
    const vd = await D.buildVoiceDayDigest({ saveId, characterId, gameTime: gt, gameId, face: '判官' });
    if (vd && vd.count > 0) {
      voicePast = { text: `${vd.section}\n${(vd.lines || []).join('\n')}`, count: vd.count };
    }
  } catch (e) {
    voicePast = null;
    try {
      require('../utils/probeLogger').probe('传音-往日结', `降级（判官取数失败 ⇒ 不注入）角色=${characterId} 因=${String((e && e.message) || '').slice(0, 60)}`);
    } catch (_) { /* 埋点静默 */ }
  }

  return {
    userId: save.userId || null,                           // ★AI 配置取自该用户（与独白链同源·见 judge）
    characterName,                                         // ★从 Character 取（不再落到裸 ID）
    gameTime: gt,
    hour,
    hourLabel: HOUR_LABEL[hour] || '',
    beadId: beadId || '',
    yaoChange: yaoChange || null,                          // ★这次变（from/to/changedYao/driftAmount）
    triggerBead: triggerBead ? {
      entryId: triggerBead.entryId, beadType: triggerBead.beadType,
      summary: _cleanSummary(triggerBead.summary),         // ★净化（半截 JSON ⇒ 可读）
      flesh: _cleanSummary(triggerBead.flesh, 700),        // ★同上（原文仍保留对话，但压掉多余空白）
      spacetime: triggerBead.spacetime, participants: triggerBead.participants
    } : null,
    nowSchedule,                                           // ★12 辰全表（含中文名）
    // ★★TD-20261117-POSTIME（丙）：她的**决策时场景快照**（本辰日程所在场景）。
    //   ★用途：①`fromSceneId` 落进 `messageMeta.fromSceneId`（trace/留痕）②日志里与实时位置对照。
    //   ★**不改任何判据**：同场景闸仍读实时位置（会典 89 红线 8 的"发送时"口径未动）。
    herSceneId,
    // ★★F-49 甲案：**她此刻实际所在**（位移/行动到达/日程权威·与 `herSceneId` 是两个时间切片）。
    //   ★只进 prompt/留痕，**不**覆盖 `herSceneId`、**不**充当 `fromSceneId`；为空 = 取不到（该行不出）。
    herActualSceneId,
    herActualSceneName,
    // ★★S2 件①：到她那儿几辰（只出档位词/辰数·同场景或不可解析 ⇒ null）
    // ★★S8 件乙（暗卫根因②·雷 2026-11-24 22:59「甲+乙同批」）：**她此刻手上在办的事**（纯输入信号）。
    //   病：判面 20 个键里零在途 ⇒ 她每次决断都从零开始 ⇒ 同一件事被反复决定（F-21）。
    //   ★只给"她看得到自己在路上"，**不新增 AI 输出键、不给"该不该重复"的规则**——判断仍归程序（件甲）。
    herActiveAction,
    spatialToPlayer,
    // ★S2c：当日传音往来（复用 voiceWorkingMemory 同一 builder·无往来 ⇒ null）
    voiceRecent,
    voicePast,                                             // ★TD-20261228-VOICE-TIMESEQ：跨日传音日结（无往来 ⇒ null）
    player: { sceneId: playerSceneId, sceneName: playerSceneName },
    playerMessage,                                         // ★2026-11-05（TD-20261104-VOICE-B2 · 雷裁乙）：玩家说的话（★回应路 · 进 prompt 的"她收到了你的话"段）
    recentBeads: (recent || []).map(b => ({ entryId: b.entryId, beadType: b.beadType, summary: _cleanSummary(b.summary), spacetime: b.spacetime, whenLabel: require('./memoryGalleryFormatter').formatEventWhen(b.spacetime, gt) || '' })),
    identityCard,
    known,                                                 // ★【她知道的】（亲见/听说·只从珠子长出来·2026-11-14）
    // ★★T5 读账（件①）：六爻净势（**只读**·`readYaoForces` 的返回原样）——
    //   ★它含 `force`（数值）：只许留在输入/探针面，**不许**原样进 prompt（见 `_formatForceLines`）
    forceLines,
    // ★★I4a：气运事实（可选）；缺 ⇒ null ⇒ prompt 不出气运段（不设门）。
    xiangshu,
    // ★在场者：**本批未取**（显式登记·不编造）——★不许在此另造一套在场判定（判例㉑ 单口径）；
    //   P3b 接线时复用 `routes/scenes.js` 的同一口径（`applyDisplacementToPresence`）后填入。
    presentCharacters: null
  };
}

/** ★拼 prompt（含 12 时辰表 + 输出契约 + 示例而非清单 + 非全知与去数值化纪律） */
const FORCE_SEGMENT_TITLE = '【后天之势】';

/**
 * ★★T5 读账（件①「接线半步」）· 定性段构造 —— ★**只出「爻名 + 侧向 + 成/未成局」**
 *
 * ── 纪律（★去数值化 · `元册 16 §3.1` · 总纲红线 7）────────────────────────────
 *   · **同族先例** = `dialoguePromptBuilder._formatHoutianDrift:1474-1492`（只出「初爻偏阳」）；
 *     ★本函数**连"基线 v…"那种版本号也不写** —— 段里**零阿拉伯数字、零数值**。
 *   · ★**判据挂在"本段逐字"上**：`buildPrompt` 另返回 `qtext`（= 本函数产出），
 *     ★**不许**对整条 prompt 跑正则 —— 整 prompt 本就带 `幅度=`(`:219`) 与时辰数(`:252`)
 *     ⇒ 对整 prompt 判 `/[\d]/` 是**必假红**（判据没有判别力）。
 *   · ★`side` 为 `null`（值恰临界或缺值）⇒ 该爻**整条省略**（照先例的"临界省略"·不写空壳）。
 *   · ★**"成局" ≠ "覆盖"**：成局只说"势够"（`readYaoForces.formed`），
 *     覆盖还须"值侧 ≠ 基线侧"（`houtianStateEngine:389`）⇒ 读侧不许说"已覆盖"（越权替她判）。
 *   · ★★**来路未定日 ⇒ 措辞降级（P0-1 · P3 反核 · 诚实性）**：`undated > 0` = 该爻有账**算不出日差**
 *     ⇒ 那笔势**没被衰减**（`factor=1`）⇒ 仍直说"已成局"就是**一句无依据的定性断言**。
 *     ★**生产实测 `atDay` 0/180**（P1-C §四·补 B-3）⇒ 本 caveat 是**常态**，不是边角。三档口径：
 *       `undated === 0`                        ⇒ `已成局` / `未成局`（干净）
 *       `0 < undated < counted`                ⇒ `已成局·来路未定日` / `未成局·来路未定日`
 *       `counted > 0 && undated === counted`（**整笔无日**）⇒ `成局未定·势无日`（**更弱一档**·不下断言）
 *     ★它**不破**去数值化（仍是定性词·零数字）；★操作面靠探针 `无日=n/m` 分辨"真成局"与"缺日堆积"。
 *
 * @param {Array} forceLines — `houtianStateEngine.readYaoForces` 的返回
 * @returns {String} 定性段逐字（无可说之爻 ⇒ **空串**，段整段省略）
 */
function _formatForceLines(forceLines) {
  const rows = Array.isArray(forceLines) ? forceLines : [];
  const names = HoutianStateEngine.YAO_NAMES || [];
  const parts = [];
  for (const r of rows) {
    if (!r || !r.side) continue;                                  // ★临界/缺值 ⇒ 省略
    const name = r.name || names[r.yao] || '某爻';                  // ★兜底不许带数字
    const undated = Number(r.undated) || 0;
    const counted = Number(r.counted) || 0;
    let verdict;
    if (undated === 0) {
      verdict = r.formed ? '已成局' : '未成局';
    } else if (counted > 0 && undated === counted) {
      verdict = '成局未定·势无日';                                 // ★整笔无日 ⇒ 更弱一档（不下断言）
    } else {
      verdict = `${r.formed ? '已成局' : '未成局'}·来路未定日`;
    }
    parts.push(`${name}偏${r.side}（${verdict}）`);
  }
  if (!parts.length) return '';
  return `${FORCE_SEGMENT_TITLE}${parts.join(' · ')}`;
}

/**
 * ★测试注入缝（同 `_api` 纪律）：定性段构造器 —— ★去数值化的机械判据**挂在此缝上**：
 *   测试把它换成"带数字的旧写法" ⇒ `qtext` 正则**必红**（证明判据有判别力·不是口头）。
 */
const _seams = { formatForceLines: _formatForceLines };

/** I4a：仅把 XiangshuField L1 facts 写成可选气运材料；无事实/缺项就不出，不伪造 stance/score。 */
function _formatXiangshuLine(field) {
  if (!field || !field.self) return '';
  const parts = [];
  if (field.self.palaceElement) parts.push(`卦宫五行：${field.self.palaceElement}`);
  if (field.timing?.hourElement) {
    const rel = field.timing.hourRelation ? `（${field.timing.hourRelation}）` : '';
    parts.push(`时辰五行：${field.timing.hourElement}${rel}`);
  }
  const season = field.timing?.seasonStrength;
  if (season?.level) {
    const factors = (season.factors || []).map(f => f && f.reason).filter(Boolean).join('；');
    parts.push(`时令：${season.level}${factors ? `（${factors}）` : ''}`);
  }
  return parts.length ? `【此刻气运】${parts.join('｜')}` : '';
}

function buildPrompt(inputs) {
  const { characterName, hour, hourLabel, yaoChange, triggerBead, nowSchedule, player, recentBeads, identityCard, forceLines, known, spatialToPlayer, voiceRecent, voicePast, herActiveAction, herActualSceneId, herActualSceneName, xiangshu } = inputs;
  // ★缺锚必须**显式**（不许拿一个空表冒充材料·独白链"缺锚即幻觉"血案的同族纪律）
  const hasAnchor = Array.isArray(nowSchedule) && nowSchedule.length > 0;
  const scheduleTable = hasAnchor
    ? nowSchedule.map(s => `  ${String(s.hour).padStart(2, '0')} ${s.label}｜${s.sceneName || '（无）'}｜${s.activity || '（无）'}`).join('\n')
    : '  ★缺（本次未取到她的日程）——**不要编造她的位置**，如需改动只许给 hours=[]';
  const yaoLine = yaoChange
    ? `${yaoChange.fromHexagram || '？'} → ${yaoChange.toHexagram || '？'}（变动爻位=${JSON.stringify(yaoChange.changedYao || [])}·幅度=${yaoChange.driftAmount ?? '-'}）`
    : '（未提供）';
  const beadLine = triggerBead
    ? `${triggerBead.beadType || '珠'}｜${triggerBead.summary || ''}${triggerBead.flesh ? `\n  正文摘要：${triggerBead.flesh}` : ''}`
    : '（未提供）';
  // ★TD-20261228-VOICE-TIMESEQ（P0-3）：有 `whenLabel`（生产 collectInputs 恒给）⇒ 渲染日期标签；老测试桩缺省 ⇒ 回落旧格式不崩
  const memory = (recentBeads || []).map(b => `  · [${b.beadType || '珠'}]${b.whenLabel ? `（${b.whenLabel}）` : ''} ${b.summary}`).join('\n') || '  （无）';
  // ★★T5 读账（件①）：**定性段**（★去数值化·只出爻名/侧向/成局）—— 无可说之爻 ⇒ 空串（整段省略）
  const qtext = _seams.formatForceLines(forceLines);
  // ★★F-49 甲案（令 §三甲案 · 2026-11-27）：【她此刻实际所在】——★**只陈述实际**。
  //   ★实际与日程不同时**不写"日程说…"的对照**：一旦并列，AI 会把"日程位置"重新当成她所在（正是要治的病）。
  //   ★取不到（无 id / 名字未解析出来 ⇒ 「某处」占位）⇒ **整行不出**（不写空壳；宁可退回旧判面，也不拿占位名冒充）。
  const actualSceneName = String(herActualSceneName || '').trim();
  const herActualLine = (herActualSceneId && actualSceneName && actualSceneName !== '某处')
    ? `【她此刻实际所在】${actualSceneName}`
    : '';
  const xiangshuLine = _formatXiangshuLine(xiangshu);

  const system = [
    '你是大荒九丘世界里的一名角色，此刻要决定一件事：**这一段的日程要不要改、改成什么**。',
    // ★★2026-11-05（TD-20261104-VOICE-B2 · 雷裁乙）：回应路 —— "她收到了你的话"
    //   ★玩家发消息给她 ⇒ ★**她收到了你的话** ⇒ ★**她决定回不回**（★不是"她自己想做"，是"你说了她回"）。
    ...(inputs.playerMessage ? ['', `【她收到了你的话】\n${inputs.playerMessage}`] : []),
    '',
    '★铁律：',
    '1. **不由你决定"要不要改"** —— 是你的经历（下面那次"变"）已经决定了你必须改；你只决定**怎么改**。',
    '2. **只用你知道的事**（下面给你的材料）。**不要**编造你没见过的场景、人物或事件。',
    '3. **场景只能用下面日程表里出现过的场景**（或明确写"不变"）。',
    '4. 用**你自己的口吻**写 reason（一句话，第一人称）。',
    '5. 一天只有 12 个时辰（0-11），你只能改其中的几个。',
    // ★★TD-20261124-NPCTRAVEL-S2 件④（治观察 B）：把 `hours` 的语义钉死成【动身辰】——
    //   否则她会把"先办事"和"动身"压进同一辰（真机血案：问路 + 动身同辰）。
    '6. ★`hours` = **你动身的辰**（不是"办事"的辰）；若你要**先办一件事再动身**，把这件事写进 `changes.activity`，动身的辰另给。',
    // ★★F-49 甲案（TD-20261127-POSNARR · 2026-11-27 雷定）：**send.content 的位置时态**——
    //   病（3516 真机 §六）：她人在销魂蚀骨楼，回信却写"行辕廊下"（把"日程该在哪"写成"已在哪"）。
    //   ★不新增 Prompt 段（并入既有【★铁律】编号），不新增 AI 输出键：只约束**文案时态**。
    '7. ★**位置时态**：`send.content` **不得**声称自己"已在／正在／就在"一个**尚未到达**的位置；'
      + '若 `changes.location`/`action` 指向你**还没到**的目标，只能写**未来意图**（"我将回X／稍后到"），不得写现在时位置断言。',
    '   ★**已到达**（行动状态=present／位移已生效）才可写"我在X"；**未到达却写现在时位置 = 违规**。'
      + '反例（违规）：人在销魂蚀骨楼，却写"我在行辕廊下等你"；正例（合规）："我这就动身回行辕，廊下等我。"',
    '',
    '★输出（严格 JSON·不要多余文字）：',
    '{',
    '  "hours": [7, 8],                     // 要改哪几个辰（0-11·不改就给空数组 []）',
    '  "changes": { "location": "<场景ID或空>", "activity": "<活动·短语>", "dialogueContext": "<她此刻的心境短语>", "interactable": true },',
    '  "scope": "chen" | "event" | "permanent",',
    '  "reason": "<第一人称一句话：为什么这么改>",',
    '  "send": [ { "content": "<你要对某人说的一句话>", "channel": "token" } ]   // ★必需·见下',
    '  "action": { "kind": "seek", "target": { "type": "character", "id": "player" } }   // ★可选·真要动身才给；去某地给 {"kind":"goto","target":{"type":"scene","id":"<场景路径>"}}',
    '}',
    '★scope 语义：chen=只这一辰（默认·最常用）；event=到这件事结束；permanent=从此改作息（**很少用**）。',
    '★若你认为"什么都不用改" ⇒ hours 给 []（这也是合法答案）。',
    '★★`send`（★**必需**·**传音**）：★**每次决断都必须说一句** —— ★哪怕不改日程，也要对玩家说一句话。',
    '  · `content` = 你要说的话（第一人称·自己口吻）；`channel` 缺省 = `token`（传音号）。',
    '  · ★**可以只发传音、不改作息**：`{"hours": [], "changes": {}, "send": [ {…} ]}` 是**合法**答案',
    '    —— 例如你只是想说一句"我明天去渡口"，并不改今天的安排。',
    '  · ★**你只管说，不问"传得到吗"**：能不能送达由**信道/信物/距离**决定（那是世界里的事）。',
    '  · ★**别为了一句传音去改 `hours`/`changes`** —— 那会让"说一句话"变成"改了作息"，不是你的本意。',
    // ★★TD-20261106-ACTION-DOMAIN-P2（令 §一 1.1）：**追加** `action`（行动意图）四条铁律 —— ★不删旧铁律。
    '',
    '★`action`（行动意图·可选·本批只认"去寻玩家"）：',
    '  1. ★**只有当你在 `send` 里说"我要去找你／去见你／来寻你"这类真的要动身的话**，才写 `action`；',
    '     ★**只说话、不动身 ⇒ 不写 `action`**（`action` 留给"真的要动身"）。',
    '  2. ★`action` **两形**：①`kind:"seek"` + `target.type:"character"` + `target.id:"player"`（去寻玩家）；',
    '     ②`kind:"goto"` + `target.type:"scene"` + `target.id:"<场景路径>"`（**去某地**·例：`"dahuang/jiuqiu/qingqiu/luoxing/siguoya"`）。',
    '     ★找别人 **本批不落**（系统会登记，**不是错**）；★**去某地只在你说"我去\<某地\>"这类话时给**，别拿它代替"去寻你"。',
    '  3. ★`action` **必须与 `hours` 同时给**（`hours` 空 ⇒ 不算动身）；',
    '     ★`action` 与 `send` **必须同指**（说了要去却不写 `action` ⇒ 系统记"承诺未落"）。',
    '  4. ★上面原三条铁律（场景限日程表／只说不做合法／别为传音改作息）**保留不变** —— `action` 不改变它们。'
  ].join('\n');

  const user = [
    identityCard ? `【她是谁】\n${identityCard}\n` : '',
    `【这次"变"】${yaoLine}`,
    `【造成它的经历】${beadLine}`,
    // ★★T5 读账（件①「接线半步」· 锁位 §二①）：新段落在【造成它的经历】与【她最近的珠】**之间**；
    //   ★无可说之爻 ⇒ `qtext === ''` ⇒ 该行**不进 prompt**（不写"【后天之势】（无）"这种空壳）
    ...(qtext ? [qtext] : []),
    `【她最近的珠】\n${memory}`,
    // ★TD-20261228-VOICE-TIMESEQ（Q1 丙案）：【她知道的】收敛为「亲见」+ 时间标签；空则不出现（不写空壳段）。
    ...(known && known.length ? [`【她知道的】\n${known.map((k) => `· ${k.whenLabel ? `[${k.whenLabel}] ` : ''}${k.what}（${k.how}）`).join('\n')}`] : []),
    // ★★TD-20261124-NPCTRAVEL-S2c（雷 2026-11-24）：当日传音往来——复用 `voiceWorkingMemory` 同一 builder（未改）。
    ...(voiceRecent && voiceRecent.text ? [voiceRecent.text] : []),
    // ★★TD-20261228-VOICE-TIMESEQ（P1-4）：跨日传音日结（与【近日传音】相邻成「今天 / 过去几天」连续时间轴）；
    //   无往来 ⇒ 整段不出（不写空壳）。跨日听说原珠旁路已由此段正道取代。
    ...(voicePast && voicePast.text ? [voicePast.text] : []),
    // ★★S8 件乙：**她此刻手上在办的事**（有才出·无则整行不出现·守"无空壳"纪律）。
    ...(herActiveAction && herActiveAction.actionId
      ? [`【她正在办】${herActiveAction.kind === 'seek' ? '去见' : '去'}${herActiveAction.target}（${herActiveAction.status}${herActiveAction.remainChen != null ? `·还剩 ${herActiveAction.remainChen} 辰` : ''}）`]
      : []),
    `【此刻】游戏时辰 ${hour}（${hourLabel}）｜玩家在：${player.sceneName || '（未知）'}（${player.sceneId || '-'}）`
      + (spatialToPlayer ? `｜\n【到你那】${spatialToPlayer.text}` : ''),
    // ★★I4a：气运材料只作可选 condition（无 field/缺项 ⇒ 整行不出）；不改其他段/不改 gate。
    ...(xiangshuLine ? [xiangshuLine] : []),
    // ★★F-49 甲案：**她此刻实际所在**（权威位置·位移/行动到达/日程）——
    //   ★取不到 ⇒ 整行不出（见上 `herActualLine`）；★与日程不同时也不写对照（只陈述实际）。
    ...(herActualLine ? [herActualLine] : []),
    `【她现行的日程（12 辰）】${hasAnchor ? '' : '★缺'}`, scheduleTable,
    '',
    '请按上面的 JSON 契约给出你的判断。'
  ].join('\n');

  // ★★`qtext` = **定性段逐字**（去数值化机械判据的唯一对象）——
  //   ★不给 `qtext` ⇒ 测试只能对**整 prompt** 跑正则 ⇒ 必被 `幅度=`/时辰数假红（锁位 §二① 的明令）。
  return { system, user, qtext, prompt: `${system}\n\n${user}` };
}

/**
 * ★行动意图归一（TD-20261106-ACTION-DOMAIN-P2 · 令 §一 1.2）
 *   · `action` 缺失 / 非对象 ⇒ `null`（合法：只说话不动身）
 *   · `kind !== 'seek'` 或 `target.type !== 'character'` 或 `target.id !== 'player'`
 *     ⇒ `null` + 探针 `行动域-意图-无效`（**不整体拒决断**·令 §一 1.2 表第二行）
 *   · 合法 ⇒ `{ kind:'seek', target:{ type:'character', id:'player' } }`（只保留契约键）
 * ★为什么不在这里"报错"：本批只登记"她想去别处/找别人"（★是合法表达，不是输出坏了），
 *   落不落成行动由连线层的 `buildShadowAction` 决定（令 §五-5「只探针、不报错」）。
 */
function normalizeAction(raw) {
  if (!raw || typeof raw !== 'object') return null;          // 缺失/非对象 ⇒ 合法空
  const kind = String(raw.kind || '');
  const target = (raw.target && typeof raw.target === 'object') ? raw.target : {};
  const type = String(target.type || '');
  const id = String(target.id || '');
  // ★★F-22（雷 2026-11-24 23:14「继续 F22」）：**"去某地"要有地方落**。
  //   原先只认 `seek + character:player` ⇒ 她说"我去思过崖"这种**场景目标**被整体丢弃（真机落到连剑坪）。
  //   现放行两形：①`seek + character:player`（去寻玩家·旧形不变）②`goto + scene:<sceneId>`（去某地）。
  const isSeekPlayer = (kind === 'seek' && type === 'character' && id === 'player');
  const isGotoScene = (kind === 'goto' && type === 'scene' && !!id);
  if (!isSeekPlayer && !isGotoScene) {
    _probe('行动域-意图-无效', `理由=kind=${kind || '-'} target=${type || '-'}:${id || '-'} 来源=parseDecision 处置=丢弃(不整体拒决断)`);
    return null;
  }
  if (isGotoScene) return { kind: 'goto', target: { type: 'scene', id } };
  return { kind: 'seek', target: { type: 'character', id: 'player' } };
}

/** ★解析 + 三闸校验（复用 `previewDecision`·单一来源） */
function parseDecision(rawText, { gameId, characterId, yaoChange } = {}) {
  const out = { ok: false, decision: null, preview: null, why: '', code: '', raw: String(rawText || '') };
  let json = null;
  try {
    const m = String(rawText || '').match(/\{[\s\S]*\}/);
    json = m ? JSON.parse(m[0]) : null;
  } catch (e) {
    out.why = `JSON 解析失败：${e.message}`;
    return out;
  }
  if (!json || typeof json !== 'object') { out.why = '未取到 JSON 对象'; return out; }

  const decision = {
    hours: Array.isArray(json.hours) ? json.hours : [],
    changes: json.changes && typeof json.changes === 'object' ? json.changes : {},
    scope: json.scope || 'chen',
    reason: json.reason || '',
    // ★★★`send`（传音）—— 雷 2026-10-08 裁「`send{content,channel}` **进决断契约**」+「**可以先只发传音**」
    //   ★★2026-10-29（TD-20261029-VOICE-FORCE-SEND · 雷裁甲）：**`send` 从可选改必需**
    //     —— ★"她想说就说" ⇒ ★**每次决断都必须说一句**（哪怕不改日程）。
    //     ★空 `send` ⇒ **判为无效输出**（`send-required`）——★不是"合法空改"，是"该说没说"。
    //   ★**结构性解析（只做形状归整，不做合法性判断）**：
    //     · 非数组 ⇒ `[]`（★**必须给 `[]` 而不是 undefined** —— 否则下游处处判空）
    //     · 每项只保留**四个契约键**：`content` / `channel` / `kind` / `payload`
    //       ★**不在这里校验信道是否开闸、是否有信物、是否同场景** ——
    //         那三道闸的**唯一权威**在 `messageBeadService.sendMessage`
    //         （★`会典 89 §三 权威面`：一事一口；此处再判一遍就是"同一语义两处实现"）
    //     · 空 `content` 的项**直接丢掉**（她"说了一句空话"不是意图，是输出坏了）
    send: (Array.isArray(json.send) ? json.send : [])
      .filter((s) => s && typeof s === 'object' && String(s.content || '').trim())
      .map((s) => {
        const item = { content: String(s.content).trim() };
        if (s.channel) item.channel = String(s.channel);
        if (s.kind) item.kind = String(s.kind);
        if (s.payload && typeof s.payload === 'object') item.payload = s.payload;
        return item;
      }),
    // ★★TD-20261106-ACTION-DOMAIN-P2（令 §一 1.2）：顶层由五键扩为**六键**（+`action`）；
    //   ★其余键仍丢弃（本批不新增其它 AI 输出键）。
    action: normalizeAction(json.action)
  };
  // ★★2026-10-29（雷裁甲）：`send` 必需 —— ★空 `send` ⇒ **判为无效输出**（该说没说）
  if (decision.send.length === 0) {
    out.why = 'send 为空（必需：每次决断都必须说一句 · TD-20261029-VOICE-FORCE-SEND）';
    out.code = 'send-required';
    return out;
  }
  const pre = previewDecision({ gameId, characterId, yaoChange, decision });
  out.preview = pre;
  out.decision = decision;
  out.code = pre.code || '';
  if (!pre.ok) {
    // ★★待裁观测点（`会典 86` §十二-①）：AI **主动**给出 `hours: []`（"什么都不改"）时，
    //   它与"输出坏了"是**两件事** ⇒ 单列专属探针 `决断-空改`，使其**可单独计数**
    //   （这是那条待裁**唯一**的数据来源：跑 N 次看它出几次）。★埋点失败静默。
    if (pre.code === 'hours-empty') {
      _probe('决断-空改', `来源=AI 角色=${characterId || '-'} 依据珠=${String(yaoChange?.beadId || yaoChange?.triggerBeadId || '-')} `
        + `范围=${decision?.scope || 'chen'} 内容=${decision?.changes?.location || '-'}/${decision?.changes?.activity || '-'} `
        + `判定=被判非法（候裁·会典86 §十二-①）`);
    }
    out.why = pre.reason;
    return out;
  }
  if (!String(decision.reason).trim()) { out.why = 'reason 为空（玩家可读面缺失）'; return out; }
  out.ok = true;
  return out;
}

/**
 * ★★判定主入口（**只读 + 一次 AI 调用·零写库**）
 * @returns {Object} { ok, decision, preview, prompt, raw, inputs, latencyMs, degraded }
 */
async function judge({ gameId, saveId, characterId, beadId, changedYao = [], level = '', playerMessage = '', timeoutMs = 90000, maxTokens = 4000, collect = true, inputs: givenInputs = null, aiConfig: givenAi = null } = {}) {
  const inputs = collect ? await collectInputs({ gameId, saveId, characterId, beadId, changedYao, level, playerMessage }) : givenInputs;
  if (!inputs) throw new Error('judge：collect=false 时必须给 inputs');

  // ① 无变不许出行（★在调用 AI 之前就拦掉——省成本也守律）
  //   ★★2026-10-26（判官层甲·雷裁）：**无珠但有变 ⇒ 放行**（复核路的"来路"是变本身，不是珠）。
  //   ★立法出处 `decisionTrace.js:57`「无来路不许出行」——★**"来路"= 有变（`changedYao` 非空），不是"有珠"**。
  //   ★复核路（日/月）本就没有珠（`userSave.js:116-117` 自记）⇒ ★**不改这个律，复核路永远出不了行**。
  const yc = { beadId: inputs.beadId, changedYao: inputs.yaoChange?.changedYao || [] };
  const hasBead = !!beadIdOf(yc);
  const hasChange = (inputs.yaoChange?.changedYao || []).length > 0;
  if (!hasBead && !hasChange) {
    return { ok: false, decision: null, preview: null, inputs, prompt: '', raw: '', latencyMs: 0, degraded: 'no-bead', why: '★无来路（缺 beadId）⇒ 不判、不写' };
  }

  // ② ★★AI 配置：与独白链**同源**（`AIConfigResolver.getUserAISettings(userId)`·判例㉑ 单入口）
  //    —— ★2026-09-21 首跑实测教训：不传 aiConfig ⇒ `ModelProvider` 报「云端 API Key 未配置，返回默认摘要」
  //      （= 元册 DEBT-09 教训的同族：**不许走默认云端预设**）。故这里**先取配置，取不到就不调**。
  let aiConfig = givenAi;
  if (!aiConfig) {
    try {
      const AIConfigResolver = require('../utils/aiConfigResolver');
      aiConfig = await AIConfigResolver.getUserAISettings(inputs.userId);
    } catch (e) {
      aiConfig = null;
      Logger.warn('[DecisionJudge] 取用户 AI 配置失败:', e.message);
    }
  }
  if (!aiConfig || !aiConfig.apiKey) {
    const why = '★AI 配置不可用（用户未配置 AI 设置）⇒ 不调用、不写';
    _probe('决断-判定', `角色=${inputs.characterName || characterId} 依据珠=${inputs.beadId} ok=false 理由=no-ai-config`);
    return { ok: false, decision: null, preview: null, inputs, prompt: '', raw: '', latencyMs: 0, degraded: 'no-ai-config', why };
  }

  const { prompt, qtext } = buildPrompt(inputs);
  // ★★P0-1（P3 反核）：**读侧也要有 `无日=`**（引擎 `爻变-势门槛` 早有 `无日=`·读侧缺）
  //   ⇒ 操作面才能分辨"**真成局**"与"**缺日堆积**"（后者是当下常态：生产 `atDay` **0/180**）。
  //   `n/m` = 六爻合计「算不出日差的条数 / 计入之势的条数」；`m` 为 0 表示无账（而非"无日"）。
  const _fl = Array.isArray(inputs.forceLines) ? inputs.forceLines : [];
  const forceUndatedSum = _fl.reduce((n, r) => n + (Number(r?.undated) || 0), 0);
  const forceCountedSum = _fl.reduce((n, r) => n + (Number(r?.counted) || 0), 0);
  _probe('决断-判定-输入', `角色=${inputs.characterName || characterId} 依据珠=${inputs.beadId} 时辰=${inputs.hour} 日程辰数=${inputs.nowSchedule.length} 材料珠=${inputs.recentBeads.length} 身份卡=${inputs.identityCard ? '有' : '★缺'} AI配置=有(${aiConfig.model || '默认'}) 势线索=${qtext ? '有' : '缺'} 无日=${forceUndatedSum}/${forceCountedSum}`);

  const startedAt = Date.now();
  let raw = '';
  let degraded = '';
  try {
    raw = await api._callModel(prompt, {
      temperature: 0.7, maxTokens, timeout: timeoutMs,
      aiConfig: { apiKey: aiConfig.apiKey, apiUrl: aiConfig.apiUrl, model: aiConfig.model }
    });
  } catch (err) {
    degraded = `ai-error:${err.message}`;
    _logCheckpoint({ point: '决断-判定', saveId, gameId, character: inputs.characterName, beadId: inputs.beadId, ok: false, degraded, latencyMs: Date.now() - startedAt, promptLength: String(prompt || '').length, promptSections: (String(prompt || '').match(/【[^】]{1,20}】/g) || []).length, promptSnippet: prompt.slice(0, 400) });
    _probe('决断-判定', `角色=${inputs.characterName || characterId} 依据珠=${inputs.beadId} ok=false 降级=${degraded}`);
    return { ok: false, decision: null, preview: null, inputs, prompt, raw: '', latencyMs: Date.now() - startedAt, degraded, why: degraded };
  }

  const parsed = parseDecision(raw, { gameId, characterId, yaoChange: yc });
  const latencyMs = Date.now() - startedAt;
  if (!parsed.ok) degraded = degraded || 'invalid-output';

  // ★全文台账（JSONL·与独白链同族）
  _logCheckpoint({
    point: '决断-判定', saveId, gameId, character: inputs.characterName, beadId: inputs.beadId,
    ok: parsed.ok, degraded: degraded || '', latencyMs,
    decision: parsed.decision, why: parsed.why || '',
    // ★★INV-20261124-PROMPTSIZE 建议①（雷 2026-11-24「决断判官日志补 promptLength；也是我们
    //   AI 自主决断架构的根基所在」）：**把判面输入体量落账**——此前只存 snippet，全量不可度量。
    //   口径：chars=全长（含系统段）· sections=【】段数（判"段数膨胀"用）· 两者都是**度量**不改行为。
    promptLength: String(prompt || '').length,
    promptSections: (String(prompt || '').match(/【[^】]{1,20}】/g) || []).length,
    promptSnippet: prompt.slice(0, 1200), responseSnippet: String(raw).slice(0, 1200)
  });
  // ★生产针（条件针·产出了才记）
  if (parsed.ok) {
    // ★★TD-20261106-ACTION-DOMAIN-P2（令 §一 P2-4③）：行尾追加 `action=` 摘要（**不改原有字段顺序**）。
    const act = parsed.decision.action;
    const actionSummary = act ? `${act.kind}/${act.target.type}:${act.target.id}` : '-';
    _probe('决断-判定', `角色=${inputs.characterName || characterId} 依据珠=${inputs.beadId} 时辰=${JSON.stringify(parsed.decision.hours)} 范围=${parsed.decision.scope} 落地=${parsed.decision.changes?.location || '-'}/${parsed.decision.changes?.activity || '-'} 耗时=${latencyMs}ms action=${actionSummary}`);
  } else {
    _probe('决断-判定', `角色=${inputs.characterName || characterId} 依据珠=${inputs.beadId} ok=false code=${parsed.code || '-'} 理由=${parsed.why} 耗时=${latencyMs}ms`);
  }

  return { ok: parsed.ok, decision: parsed.decision, preview: parsed.preview, inputs, prompt, raw, latencyMs, degraded, why: parsed.why || '' };
}

/** ★消费针（供 CLI / P3b 记「谁用了这条判定」） */
function probeConsumed({ characterName, beadId, decision, consumer = 'unknown' }) {
  _probe('决断-判定-被消费', `消费者=${consumer} 角色=${characterName || '-'} 依据珠=${beadId || '-'} 时辰=${JSON.stringify(decision?.hours || [])} 范围=${decision?.scope || '-'}`);
}

module.exports = {
  HOURS_PER_DAY,
  HOUR_LABEL,
  LOG_FILE,
  collectInputs,
  buildPrompt,
  parseDecision,
  normalizeAction,
  judge,
  probeConsumed,
  // ★T5 读账（件①）：定性段构造 + 其注入缝（去数值化机械判据挂在缝上）
  _formatForceLines,
  _seams,
  _api: api                                              // ★测试注入缝（改 api._callModel 即 mock）
};
