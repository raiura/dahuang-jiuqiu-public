/**
 * sceneDialogueContextBuilder — 同场景对话珠息序列聚合器
 * （TD-YAOENGINE-CONTEXT-AGG，2026-08-27 雷定音 Q4：独立 service，职责单一；
 *   recallByTimeWindow 已复杂不并入）
 *
 * 哲学根基：元册28 封珠即凝 + 2026-08-27 雷定音③「计数各自独立 = 渲染层拼接」——
 *   封珠规则（9息为极）不变；本聚合器只做「同一场景内全部对话珠（open+closed）的
 *   息序列按时空排序拼接」的呈现层视图，各珠 roundCount 原样保留。
 *
 * 场景隔离铁律（TD-PRESENCE-20260822 精神延续）：严格 ownerId = sceneId，
 *   跨场景永不聚合。
 *
 * 三端消费：
 *   导演 ScriptwriterAgent【当前对话息序】（Q1/Q5：全量/用户上限 + 按珠分组；★SURGE-20260920-B1
 *     段名随「对话流」语义改·原【本场景息序】）
 *   独白 SubjectiveSensingService【对话气血】（Q3/Q6：读 closed + 复用 contextRounds）
 *   感知 CharacterAgent【最近 N 息】（Q2：3-5 息 + 独白改造的现实）
 *
 * @module services/sceneDialogueContextBuilder
 */

'use strict';

const models = require('../models');
const Logger = require('../utils/logger');
// TD-20260915-MOVEMENT-PHASE 案C：对话珠相位词表单源化——引用 constants/beadExpansion 基座
const { DIALOGUE_PHASE } = require('../constants/beadExpansion');
// ★D-7 甲案（INV-20260929-TIMEAXIS2 §七 Q-1 · 2026-09-29 T0 批 · 零行为变化）：
//   时辰轴常量**收回唯一权威** `config/time-hierarchy`（改前本文件 `_absGameHours` 内联 `12*30*12` 字面量
//   ⇒ 权威一改本处不跟；同族先例 `evolution/evolutionTimeUtils.js` · `recallByTimeWindow.js:59`）。
const { TIME_HIERARCHY } = require('../config/time-hierarchy');

// 公开发言者白名单（characterId 角色过滤时保留）：
//   'player' = 玩家（dialogueBeadService `_buildSegments` 首段恒为玩家输入·原 :1288）
//   '旁白'   = 叙述段（ResponseParser narration type='旁白' → speakerId='旁白'）
//   'npc'    = 未解析角色名兜底（dialogueBeadService `_buildSegments` 的 `'npc'` fallback（原 :1293））——共享珠内属公开对话，
//              列入白名单防误丢；如需更严口径可移除（实测观察点后定）
const PUBLIC_SPEAKER_IDS = ['player', '旁白', 'npc'];

// 防爆安全顶：聚合息数硬上限（Q1 定音「场景分离后几乎不膨胀」，此为病态数据保险丝，
// 非常态钳制——常态钳制由调用方 recentFull/contextRounds 承担）
// ★ SURGE-20260920-B2（QMZ-20260920-002 单位统一）：口径改「息=round」（与 9 息封珠闸同单位），
//   旧实现对 segments（段）计数——段≈息×4~5，HARD_CAP 实际比字面紧 4~5×。
const HARD_CAP_ROUNDS = 60;

// ★ SURGE-20260920-B1 对话流延续窗（雷定音 2026-09-20 · TD-20260920-PLAYTEST-SURGE 批B · DESIGN-20260920-CONTINUITY-WINDOW A案）
//   语义：息序聚合单位从「场景」改「对话流（sitting）」——同场景内**时空邻接**的对话珠序列。
//   旧实现以 sceneId 单键聚合场景全史，把「同地点」当「同一场对话」（时空重叠缺陷：
//   3516 档坊市主街 1月1日07辰封珠与 1月7日08辰珠相隔 72 时辰被缝成一条）。
//   规则（A案·辰距阈值）：自最新珠向前回溯，相邻珠游戏辰距（后珠起始辰 − 前珠估末辰）≤ 本阈值
//   ⇒ 同流；超限断流。断流≠删除：流外对话历史由凝练珠召回链承担（元册28 分层哲学）。
//   跨子夜不设特例（雷定音：按累计游戏时算·日凝练珠侧面补位）。
//   ★拓展锚：调阈值只动此处；流判定单测 scene-dialogue-context-builder.test.js「对话流」组。
const CONTINUITY_WINDOW_HOURS = 2;

// 绝对游戏时（时辰累计）——公式与权威 evolutionTimeUtils._calculateGameDays 的常量逐字一致
// （12时辰/日·30日/月·12月/年），勿在此处另立常量防漂移
// ★D-7 甲案（2026-09-29 T0 批·零行为变化）：常量**改引唯一权威** `TIME_HIERARCHY`；
//   ★旧值留痕（④-22）：改前逐字 `year * 12 * 30 * 12 + month * 30 * 12 + day * 12 + hour`。
//   ★乘法**结合顺序逐字保留**（`year * MPY * DPM * HPD`）⇒ 与旧式**逐位相同**（不限整数域）。
function _absGameHours(st) {
  if (!st) return null;
  const { year = 0, month = 1, day = 1, hour = 0 } = st;
  return year * TIME_HIERARCHY.MONTH_PER_YEAR * TIME_HIERARCHY.DAY_PER_MONTH * TIME_HIERARCHY.HOUR_PER_DAY
    + month * TIME_HIERARCHY.DAY_PER_MONTH * TIME_HIERARCHY.HOUR_PER_DAY
    + day * TIME_HIERARCHY.HOUR_PER_DAY
    + hour;
}

/**
 * 同场景对话珠息序列聚合
 *
 * @param {Object} params
 * @param {String} params.gameId
 * @param {String} params.saveId
 * @param {String} params.sceneId - 场景 ID（空 = 降级返回空聚合，跨场景永不聚合）
 * @param {String} [params.characterId] - **演员面**（独白/感知用·F-45 批2 起语义）：
 *   ★非空 ⇒ 主源=**她的角色副本**（`ownerType:'character', ownerId:characterId`·完整段不裁；
 *     她在场就听得到其他角色台词与旁白）；角色副本一颗可用珠都没有（legacy 旧档）⇒ 回退场景珠，
 *     回退珠必须 `participants` 含她 或 有 `speakerId===characterId` 的段（fail-closed），且
 *     回退路径**保留**原 speaker 白名单（她不知道别人私下说了啥）。
 *   ★空 ⇒ 导演/场景面：全量场景珠 + 原 speaker 白名单（行为逐字不变）。
 * @param {Number} [params.recentFull] - 最近 N 息上限（**息=round**·SURGE-20260920-B2 单位统一，与
 *   9 息封珠闸同单位；导演息序上限/感知近 N 息用）；≤0 或非正整数 = 全量（默认）。
 *   截断以珠为原子（不拆珠不拆轮）·至少保留最新一颗。
 * @returns {Promise<{
 *   beads: Array<{ beadId: String, phase: String, roundCount: Number,
 *     gameHour: Number|null, participants: Array<String>,
 *     segments: Array<{ speakerId: String, speakerName: String, text: String }> }>,
 *   totalRounds: Number,    // **当前对话流**总息数（SURGE-20260920-B1 流外断流珠不计·钳制前·息=round）
 *   returnedRounds: Number, // 实际返回息数（整珠钳制后·息=round·与页脚「共 X 息」同单位）
 *   truncated: Boolean,     // 是否被 recentFull/HARD_CAP 钳制（★断流≠截断——流外历史不算截断）
 *   beadCount: Number,      // 当前流珠数（open+closed）
 *   sceneId: String,
 *   territoryLine: String   // 疆域归属行（TD-TERRITORY-WC2 D2：无归属=''零行；只述归属不述消长）
 *   geoLine: String         // 地理包含链行（TD-HUANGJI-GEO：「此地在哪」根→当前「·」链·派生失败=''零行；只述位置不述归属）
 *   terrainLine: String     // ★此地近况行（TD-20261012-PLACEFACTS 乙-1：`scenes.hourlyAtmosphere.default` 原句 ⇒ `【此地】…`；
 *                           //   空/缺=''零行。★与【场景】行的两轴合成值**会有短重复**（有意接受·保"整行可裁剪"）；
 *                           //   取数走 `SaveReadResolver.getScene`（快照红线·零新增集合查询））
 * }>}
 */
async function aggregateSceneDialogueSegments({ gameId, saveId, sceneId, characterId = null, recentFull = 0, nowSpacetime = null }) {
  const empty = { beads: [], totalRounds: 0, returnedRounds: 0, truncated: false, beadCount: 0, sceneId: sceneId || '', territoryLine: '', geoLine: '', terrainLine: '' };
  if (!gameId || !saveId || !sceneId) return empty; // 场景隔离：无 sceneId 不聚合

  try {
    const { ChronicleV2 } = models;

    // ── 疆域归属行（TD-TERRITORY-WC2 D1/D2/D3，2026-08-28 雷定音）：场景归属=门内近况（亲历第一手环境）──
    // D3 准入：Scene.factionOwnershipCache.factionId 非空（String 化归一·W-A 已填坑）；只述归属不述消长
    //   （dynamics/trend 一律不取——三链铁律 §1.3）。M-3 降级分离：独立 try/catch，归属读取失败静默
    //   territoryLine=''，绝不拖垮息序聚合（对齐 CharacterAgent 近N息独立降级先例）。
    let ownership = null;
    let territoryLine = '';
    try {
      const TerritoryService = require('./territoryService'); // 现地导出形状：module.exports = TerritoryService（类直出·原 :135）
      ownership = await TerritoryService.getSceneOwnership(gameId, sceneId, saveId); // HJVP2（71 清单 §5.3）：第三参 saveId 接线——P2 起玩法链归属行真走快照；快照无/旧档仍 fallback（语义零变·红线）
      // D2 行形状：无归属=零行（''），不注「无主」——留白语义与染色一致
      territoryLine = (ownership && ownership.factionName) ? `【疆域】此地为「${ownership.factionName}」辖境` : '';
    } catch (_) { /* 归属读取失败静默降级（无归属零行） */ }

    // ── 地理包含链行（TD-HUANGJI-GEO V1/V2，2026-08-31 雷定音 G1 案A/G2 案B/G3 改判/G4 案B）──
    // 「此地在哪」=结构真值·包含链（必然在场·不触发）；与上方 territoryLine「此地归谁」双行并存
    //   互不越权（geoLine 生产不读 ownership、territoryLine 生产不读链）。G3 改判条款：全链渲染
    //   不截断·无行长钳制。M-3 降级分离：独立 try/catch，派生失败 geoLine='' 零行，绝不拖垮
    //   息序聚合（上方 M-3 先例逐字同构）。快照红线（G4）：链上溯读 Scene 走 deriveGeoLine 内
    //   SaveReadResolver.getScene（禁 Scene.findOne 直查=偷模板违宪）。
    let geoLine = '';
    let geoChainDepth = 0;
    let geoSrc = 'full';
    // ★★TD-20261012-PLACEFACTS 乙-1（2026-10-12 负责人批「先做乙-1 的推荐方法」）：
    //   **此地近况行** —— 取 `scenes.hourlyAtmosphere.default`（该档"地利"原句）**单独成行**。
    //   ★为什么取这一句：`TimeEngine.getHourAtmosphere`（`timeEngine.js:546-567`）的态②把
    //     `${terrain}；此刻${天时}` **合成进【场景】行的氛围** ⇒ 这句话**已经在 prompt 里**，
    //     只是**混在【场景】行内** ⇒ ★**"可裁剪性"为零**（用户批："按需提取"需要整行可加可减，
    //     而从「星落镇 数万人围绕…；此刻午后慵懒」里抠不出那半句）。
    //   ★实取（2026-10-12·星落镇 h7）：地利句 40 字 / 该合成行 52 字 ⇒ 独立成行后**会有短重复**，
    //     这是**有意接受的代价**（负责人批"先做乙-1"；拆轴=乙-2 留待"按需提取"落地后再评估）。
    //   ★取数走 `SaveReadResolver.getScene`（**快照红线**：上溯读 Scene 必走 resolver 口，
    //     与同段 `deriveGeoLine` 内 `:321` 同一口径）⇒ **零新增集合查询**（本函数本就要读当前档）。
    //   ★零行语义：`hourlyAtmosphere.default` 空 ⇒ `terrainLine=''` ⇒ 该行不出（与 territoryLine 同纪律）。
    //   ★★取数**不多查一次**（2026-10-12 定形）：`deriveGeoLine` 上溯时**本来就逐级读 `getScene`**
    //     ⇒ 令其把**当前档**（`ids[0]` 那一级的 doc）随返回值带回，地利句从它身上取 ——
    //     ★这样 `getScene` 调用次数**仍等于链长**（`tests/scene-dialogue-context-builder.test.js:411` 的 GEO④ 锚原样成立）。
    let terrainLine = '';
    try {
      const derived = await deriveGeoLine(gameId, sceneId);
      geoLine = derived.line;
      geoChainDepth = derived.depth;
      geoSrc = derived.src;
      // ★TD-20261012-PLACEFACTS 乙-1：地利句从**同一次上溯**带回的当前档上取（零新增查询）
      const terrain = String((derived.sceneDoc && derived.sceneDoc.hourlyAtmosphere && derived.sceneDoc.hourlyAtmosphere.default) || '').trim();
      if (terrain) terrainLine = `【此地】${terrain}`;
    } catch (_) { /* 地理链派生失败静默降级（零行）——★terrainLine 同在此降级（三行原子性） */ }
    // 查询写法对齐 recallByTimeWindow `recallSceneChannel` 的 `ChronicleV2.find`（场景通道·原 :254-261），差异两点：
    //   ① 去 'vrc.dialogue_meta.phase': 'closed' 过滤——open+append+closed 全要（Q4 定音）
    //   ② 升序排序（息序列阅读顺序：旧→新）；recall 的降序是召回扫描语义，不可照搬
    const cid = characterId ? String(characterId) : null;
    const DIALOGUE_SORT_SPEC = [['spacetime.year', 1], ['spacetime.month', 1], ['spacetime.day', 1], ['spacetime.hour', 1], ['createdAt', 1]];
    const DIALOGUE_SELECT_FIELDS = 'vrc.dialogue_meta.phase vrc.dialogue_meta.roundCount vrc.dialogue_meta.maxRounds vrc.dialogue_meta.segments spacetime createdAt participants';
    // 场景珠查询（导演/场景面原查询；演员面回退路径复用同口径）
    // 2026-12-25 L-06 补功课（读口执行漏洞修复）：补排 tainted——原只滤了角色副本（:199），
    // 导致副本全被 taint 排掉后 charUsable=false 触发 fallback 读未过滤的 tainted 共享珠，taint 隔离被回喂架空。
    const findSceneDocs = () => ChronicleV2.find({
      gameId,
      saveId,
      ownerType: 'scene',
      ownerId: sceneId,
      eventType: 'dialogue',
      'metadata.claimsAudit.tainted': { $ne: true }
    })
      .sort(DIALOGUE_SORT_SPEC)
      .select(DIALOGUE_SELECT_FIELDS)
      .lean(); // lean 快照：容忍 open 珠 appendRound 半写

    // ── ★★F-45 批2（TD-20261127-ACTORFEED §三 A·2026-11-27 定音）：演员面取数口径 ──
    //   病：同一场景里「她不在场」的旧珠也进她的【最近 N 息】/【对话气血】；且她在场时旧实现按
    //     speaker 白名单裁段，把其他角色台词整段丢掉（她的视角反而残缺）。
    //   药（只动演员面·导演面 cid=null 走原场景查询逐字不变）：
    //   ① 主源 = **她的角色副本**：千目凝珠 openDialogue/_spawnCharacterBead 为每个在场角色各写一颗
    //      `ownerType:'character', ownerId:charId, eventType:'dialogue'`，`spacetime.sceneId` 与共享珠同写
    //      （dialogueService._extractSpacetimeFromWorldState:3031 ⇒ openDialogue finalSpacetime 透传）。
    //      角色副本存的就是**本轮完整 segments**（含其他角色台词与旁白）⇒ 她在场就听得到全部，不裁段。
    //   ② 主源「可用」判据：至少一颗珠有非空段（0 段空珠不构成主源）。可用 ⇒ **只用角色副本**。
    //   ③ legacy 回退（fail-closed）：她一颗可用副本都没有（旧档/当时不在场）⇒ 回退场景珠，但每颗珠
    //      必须 `participants` 含她 或 有 `speakerId===cid` 的段，不满足整珠跳过（宁缺不猜）；
    //      回退路径**保留**原 speaker 白名单（场景珠形状下仍防他人私聊泄漏）。
    //   ④ 输出形状/疆域·地理·地利三行不变（三行仍按 sceneId 派生，与取数源解耦）。
    //   ★盲区：历史珠部分 `spacetime.sceneId` 缺写（dialogueBeadService:1440 注「部分历史珠子
    //     spacetime 未带 sceneId，fallback 到顶层 sceneId」）⇒ 这类副本查不到 ⇒ 走 ③ 回退，不误判为「她无副本」。
    let docs;
    let actorSource = '空'; // 探针用：'角色副本' | '场景回退' | '空'（导演面/无 characterId）
    if (cid) {
      const charDocs = await ChronicleV2.find({
        gameId,
        saveId,
        ownerType: 'character',
        ownerId: cid,
        eventType: 'dialogue',
        'spacetime.sceneId': sceneId,
        // ★F-42 P2b：封珠声明审计 tainted ⇒ 角色副本不进本读口（不删历史，只是不消费）
        'metadata.claimsAudit.tainted': { $ne: true }
      })
        .sort(DIALOGUE_SORT_SPEC)
        .select(DIALOGUE_SELECT_FIELDS)
        .lean();
      const charUsable = (charDocs || []).some(
        d => ((d?.vrc?.dialogue_meta?.segments) || []).some(s => (s?.text || '').trim())
      );
      if (charUsable) {
        docs = charDocs || [];
        actorSource = '角色副本';
      } else {
        docs = await findSceneDocs();
        actorSource = '场景回退';
      }
    } else {
      docs = await findSceneDocs();
    }

    const candidateCount = (docs || []).length;
    // F-45 批2 只读探针（仅演员面打·导演面零行·不改既有「聚合-场景息序」行）：
    //   候选珠=查询返回珠·采用珠=最终返回珠·跳过珠=候选−采用（含取数失配/0段/断流/截断）。
    const emitActorFeedProbe = (returnedBeads, returnedRounds) => {
      if (!cid) return;
      try {
        const { probe } = require('../utils/probeLogger');
        const segCount = (returnedBeads || []).reduce((n, b) => n + (b.segments || []).length, 0);
        probe('聚合-演员取数', `角色=${cid} 源=${actorSource} 候选珠=${candidateCount} 采用珠=${returnedBeads.length} 跳过珠=${candidateCount - returnedBeads.length} 段数=${segCount} 息数=${returnedRounds}`);
      } catch (_) { /* 埋点静默 */ }
    };

    const allBeads = [];
    let totalRounds = 0;

    for (const doc of docs || []) {
      const meta = doc?.vrc?.dialogue_meta || {};
      let segments = (meta.segments || []).filter(s => (s?.text || '').trim());
      if (cid && actorSource === '场景回退') {
        // legacy 回退 fail-closed：她须在 participants 或确有她的段 ⇒ 否则整珠跳过（旧场不进她的息序）
        const inParticipants = (doc.participants || []).map(String).includes(cid);
        const spoke = segments.some(s => String(s.speakerId) === cid);
        if (!inParticipants && !spoke) continue;
        // 回退路径保留原 speaker 白名单（她不知道别人私下说了啥）
        segments = segments.filter(s => String(s.speakerId) === cid || PUBLIC_SPEAKER_IDS.includes(String(s.speakerId)));
      }
      // 角色副本路径：不裁段（完整段=她的视角：其他角色台词与旁白都在）
      if (!segments.length) continue; // 0 段空珠（如移动封珠）不锚流不渲染
      allBeads.push({
        beadId: String(doc._id || ''),
        phase: meta.phase || DIALOGUE_PHASE.OPEN,
        roundCount: meta.roundCount ?? segments.length,
        // ★★P2B2-FIX S-1：带出 maxRounds（封顶上限·缺省 9 是定音不是配置）——
        //   导演面头行渲染 `〔展开中·第N息/共M息〕` 要它；缺则消费侧按 9 兜底。
        maxRounds: (typeof meta.maxRounds === 'number' && meta.maxRounds > 0) ? meta.maxRounds : 9,
        gameHour: doc.spacetime?.hour ?? null,
        spacetime: doc.spacetime || null, // 流判定用（不外泄形状）
        participants: (doc.participants || []).map(String),
        segments: segments.map(s => ({
          speakerId: String(s.speakerId || ''),
          speakerName: s.speakerName || '',
          text: (s.text || '').trim()
        }))
      });
      totalRounds += meta.roundCount ?? segments.length;
    }

    // ── ★ SURGE-20260920-B1 对话流回溯（DESIGN-20260920-CONTINUITY-WINDOW A案·雷定音 2026-09-20）──
    // 自最新珠向前：相邻珠辰距 = 后珠起始绝对游戏时 − 前珠估末辰（起始 + roundCount−1·1息≈1时辰估法）
    //   ≤ CONTINUITY_WINDOW_HOURS ⇒ 同流继续；超限断流。断流珠**不渲染不计数**（totalRounds 只算当前流），
    //   留给凝练召回链。spacetime 缺失按同辰处理（数据贫≠分离证据·宽接续）。
    //   注：断流不是「截断」——truncated 只表达 recentFull/HARD_CAP 钳制（导演语义：上限截断自提示），
    //   流外历史是「本来就不属于这场对话」。
    let beads = allBeads;
    let streamCount = 1;
    let streamCutCount = 0;
    // ── ★ GW-20260920-029 now 锚（goal-ef197432 R12·2026-09-22·批B A案语义补盲区）──
    // 病灶实证：1/8 9辰 银蕊对话开启时（thought-prompts.log 09-21T23:48），本聚合器把 1/7 的
    //   已封旧流整流判为「当前流」返回（【最近 N 息】标题「你方才身处的对话」装着昨日息原文）
    //   ——因为珠间回溯只做**珠间相对**断流，没有「现在」参照：库里最新珠永远被当「方才」。
    //   叠加显影/记忆两通道无日期锚 ⇒ 银蕊把 1/1 旧事说成「昨日申时」（时间混淆三因子之一）。
    // 修=nowSpacetime（当前游戏时刻·调用方传入）：最新珠估末辰距 now > CONTINUITY_WINDOW_HOURS
    //   ⇒ 整流判旧（当前无进行中的对话流）——**执行批B A案「数日前的同场景息原文不再进感知」
    //   的已定音语义**（1/7 流对 1/8 就是数日前），旧流交凝练召回链（断流≠删除）。now 缺省不判
    //   （向后兼容·存量调用方零破坏）。
    if (nowSpacetime && allBeads.length > 0) {
      const latest = allBeads[allBeads.length - 1];
      const latestStart = _absGameHours(latest.spacetime);
      const nowAbs = _absGameHours(nowSpacetime);
      if (latestStart !== null && nowAbs !== null) {
        const latestEnd = latestStart + Math.max(latest.roundCount - 1, 0);
        if (nowAbs - latestEnd > CONTINUITY_WINDOW_HOURS) {
          // 整流判旧：当前无进行中的对话流（流外历史是「本来就不属于这场对话」·批B 原语义）
          beads = [];
          streamCount = 0;
          streamCutCount = allBeads.length;
          totalRounds = 0;
          try {
            const { probe } = require('../utils/probeLogger');
            probe('聚合-场景息序', `now锚判旧: 场景=${sceneId} 最新珠末辰距现在${nowAbs - latestEnd}辰>2 ⇒ 整流判旧（${allBeads.length}珠${allBeads.reduce((n, b) => n + b.roundCount, 0)}息不入「方才对话」）`);
          } catch (_) { /* 埋点静默 */ }
          // 直接按流空返回（形状与 :266 主 return 逐字段一致）
          emitActorFeedProbe([], 0); // F-45 批2：演员面取数探针（判旧=采用 0；导演面零行）
          return {
            beads: [], totalRounds: 0, returnedRounds: 0, truncated: false,
            beadCount: 0, sceneId, territoryLine, geoLine
          };
        }
      }
    }
    if (allBeads.length > 1) {
      streamCount = 1;
      for (let i = allBeads.length - 1; i >= 1; i--) {
        const prev = allBeads[i - 1];
        const cur = allBeads[i];
        const prevStart = _absGameHours(prev.spacetime);
        const curStart = _absGameHours(cur.spacetime);
        if (prevStart === null || curStart === null) continue; // 数据贫：宽接续
        const prevEnd = prevStart + Math.max(prev.roundCount - 1, 0);
        if (curStart - prevEnd > CONTINUITY_WINDOW_HOURS) {
          prev._streamBreak = true; // prev 与其前一珠之间断流（标记在断口前珠）
          streamCount++;
        }
      }
      const lastIdx = allBeads.length - 1;
      let cutIdx = 0; // 当前流的首珠下标（自尾回溯遇 _streamBreak 即止）
      for (let i = lastIdx; i >= 1; i--) {
        if (allBeads[i - 1]._streamBreak) { cutIdx = i; break; }
      }
      streamCutCount = cutIdx; // 断点之前的珠数=被流判定排除数
      beads = allBeads.slice(cutIdx);
      // 流内重算总息（totalRounds 语义收窄为「当前流总息」）
      totalRounds = beads.reduce((n, b) => n + b.roundCount, 0);
    }

    // ── ★ SURGE-20260920-B2 整轮截断（QMZ-20260920-002 单位统一）──
    // 旧：按 segments（段）切尾，可把一轮（玩家输入+AI整套回应）拦腰截断，且页脚与
    //     roundCount（息）并排造成「24 息/共 5 息」自相矛盾。
    // 新：limit 按「息=round」计；截断以**珠为原子**（珠=1~9息的原生容器·各珠计数独立 Q5），
    //     自最新珠按整珠纳入直至预算尽——不拆珠不拆轮；至少保留最新一颗（诚实页脚）。
    const limit = (Number.isInteger(recentFull) && recentFull > 0) ? Math.min(recentFull, HARD_CAP_ROUNDS) : HARD_CAP_ROUNDS;
    let truncated = false;
    let returnedRounds = beads.reduce((n, b) => n + b.roundCount, 0);
    if (returnedRounds > limit) {
      truncated = true;
      let remain = limit;
      let keepFrom = beads.length - 1; // 至少保留最新一颗
      for (let i = beads.length - 1; i >= 0; i--) {
        if (beads[i].roundCount <= remain) { remain -= beads[i].roundCount; keepFrom = i; }
        else break; // 该珠整珠装不下 → 弃（不拆珠）
      }
      beads = beads.slice(keepFrom);
      returnedRounds = beads.reduce((n, b) => n + b.roundCount, 0);
    }
    // 清理内部标记（不外泄）
    for (const b of beads) delete b._streamBreak;
    for (const b of allBeads) delete b._streamBreak;

    // 埋点（TD 红线：埋点随施工同批落地，生产侧）
    // ★ SURGE-20260920-B1/B2 探针扩展：流数/断流珠数（B1 对话流观测）·返回息改整轮口径（B2 单位统一）
    try {
      const { probe } = require('../utils/probeLogger');
      probe('聚合-场景息序', `场景=${sceneId} 珠数=${beads.length} 流数=${streamCount} 断流弃珠=${streamCutCount} 总息=${totalRounds} 返回息=${returnedRounds} 截断=${truncated ? '是' : '否'} 角色过滤=${cid || '无'}`);
      // S41-疆域语镜 生产针（TD-TERRITORY-WC2 N2·M-2 拆针口径：builder 无 caller 信息，
      //   consumer 落三消费针各补疆域字段；无归属不记=留白即常态，噪音零——与 S37 条件针同构）
      if (territoryLine) probe('S41-疆域语镜', `场景=${sceneId} 势力=${ownership.factionName} 行长=${territoryLine.length}`);
      // S47-地理行 生产针（TD-HUANGJI-GEO V4）：行长=存照观测值·绝不作钳制（G3 改判）；链层=parentRef
      //   链深含自身级；派生源=full（resolver 全链命中）/fallback×N（含「某处」回退 N 级·M7 字面定死·
      //   TEST-GUIDE-GEO T4 对账口径）。无链不记=留白即常态（与 S37/S41 同构）。
      if (geoLine) probe('S47-地理行', `场景=${sceneId} 链层=${geoChainDepth} 行长=${geoLine.length} 派生源=${geoSrc}`);
    } catch (_) { /* 埋点静默 */ }
    // ★F-45 批2 演员取数只读探针（仅演员面；导演面零行——「聚合-场景息序」行逐字未变，本针独立）
    emitActorFeedProbe(beads, returnedRounds);

    return { beads, totalRounds, returnedRounds, truncated, beadCount: beads.length, sceneId, territoryLine, geoLine, terrainLine };
  } catch (e) {
    Logger.warn('[SceneDialogueContext] 聚合失败（降级空）:', e.message);
    return empty;
  }
}

/**
 * 地理包含链派生（TD-HUANGJI-GEO V1，2026-08-31 雷定音 G1 案A/G4 案B）——文件内私有助手
 *   （勿进 exports：subjective-sensing.test.js requireActual 展开 mock 依赖现 exports 面）。
 *
 * 沿 parentRef 链（scene `parentRef` 字段·层级唯一权威（原 :45-51）；virtual parentId 路径切段非权威勿用）自当前场景
 * 逐级上溯至根，逐级解展示名，「 · 」拼接（根→当前）。
 *
 * 两级读法分工（快照红线 G4）：
 *   ① 链上溯读 Scene（取 parentRef）走 SaveReadResolver.getScene（快照优先→fallback 模板·P2 接入零改；
 *      禁 Scene.findOne 直查=偷模板违宪——照 territoryService `SaveReadResolver` 读口收敛（原 :27）·`getSceneOwnership`（原 :133-139）单口先例）
 *   ② 逐级展示名走 SceneNameResolver.resolve（TTL 5min Map 缓存现役复用·负缓存兜底·未命中 FALLBACK
 *      「某处」沿用·拼音永不进文案 GW-013）
 *
 * 降级语义（M7 施工者定死·注释存照·TEST-GUIDE-GEO T4 对账口径）：
 *   - 链断裂（parentRef 指向不存在/废弃场景）：断点即止，已收集 id 照常解名（断级自然落「某处」负缓存）
 *   - 当前场景文档缺失（getScene 首口 null）：该 id 已入列·单级 resolver 名兜底出行（保「必然在场」渲染语义）
 *   - 防环护栏：walked>=9 硬断+Logger.warn（写侧 scene `parentRef` pre-save 环检测/hops 硬断（原 :285-291/:305-307）已防·读侧自卫）
 *
 * @param {String} gameId
 * @param {String} sceneId
 * @returns {Promise<{line: String, depth: Number, src: String}>}
 *   line='【地理】…'（空链=''）·depth=链层（含自身级）·
 *   src='full'（resolver 全链命中）| 'fallback×N'（N=含「某处」回退级数）
 * @private
 */
async function deriveGeoLine(gameId, sceneId) {
  const SceneNameResolver = require('./sceneNameResolver'); // 懒加载（照 aggregate 内 TerritoryService 先例·防循环依赖）
  const SaveReadResolver = require('./saveReadResolver');
  const GEO_FALLBACK_NAME = '某处'; // SceneNameResolver FALLBACK 字面（sceneNameResolver `FALLBACK`（原 :14·未导出）·此处对齐）
  const ids = [];
  let cur = sceneId;
  let walked = 0;
  let firstDoc = null; // ★TD-20261012-PLACEFACTS 乙-1：上溯第一级（=当前档）的 doc，随返回值带回（供地利句取用·零新增查询）
  while (cur) {
    if (walked >= 9) { // 防环护栏：parentRef 链异常成环时按 depth≤9 硬断（scene.js depth max:9）
      Logger.warn(`[SceneDialogueContext] 地理链防环护栏硬断: scene=${sceneId} walked=${walked}`);
      break;
    }
    ids.push(cur);
    walked++;
    const doc = await SaveReadResolver.getScene(gameId, cur); // 上溯读 Scene 必走 resolver 口（快照红线）
    if (walked === 1) firstDoc = doc; // ★只在第一级记（=当前场景档）
    const parent = (doc && doc.parentRef) ? String(doc.parentRef) : '';
    if (!parent) break; // 根场景（parentRef=''）止 / 断链（doc=null）止——该 id 已入列·照解名
    cur = parent;
  }
  if (!ids.length) return { line: '', depth: 0, src: 'full', sceneDoc: null };
  const names = [];
  let fallbackLevels = 0;
  for (const id of ids) {
    const n = await SceneNameResolver.resolve(gameId, id); // TTL 缓存现役复用
    if (n === GEO_FALLBACK_NAME) fallbackLevels++;
    names.push(n);
  }
  const joined = names.reverse().join(' · '); // 反转=根→当前
  return {
    line: `【地理】${joined}`,
    depth: ids.length,
    src: fallbackLevels > 0 ? `fallback×${fallbackLevels}` : 'full',
    // ★TD-20261012-PLACEFACTS 乙-1：当前档 doc（`ids[0]` 那一级）——**加性键**，
    //   供 `aggregateSceneDialogueSegments` 取 `hourlyAtmosphere.default`（地利句）用；
    //   ★调用方若不需要可忽略（本函数是 `@private`，返回形状由本模块自持）。
    sceneDoc: firstDoc
  };
}

module.exports = {
  aggregateSceneDialogueSegments,
  PUBLIC_SPEAKER_IDS,
  HARD_CAP_ROUNDS,
  // ★★TD-20261214-XUZHU-P2C（令 X-2 / Q1 定音）：续珠判据的「辰距阈值」= 本文件的**同一口径**
  //   （雷 2026-09-20 定音 A 案 · 对话流 sitting 邻接窗）。导出只为**不复制字面量 2**：
  //   `dialogueBeadService.resolveContinuation` 直接引这里 ⇒ 改阈值只动本处（单口径）。
  CONTINUITY_WINDOW_HOURS
};
