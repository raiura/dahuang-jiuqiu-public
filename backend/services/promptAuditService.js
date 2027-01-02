/**
 * PromptAuditService — Prompt 哨点审计服务（SPRINT-30-SENTINEL，零 AI，纯字符串扫描）
 *
 * 职责：对每条最终发送给 AI 的 Prompt 做「体检」——
 *   段落存在性 / 条件段判定 / 长度 / 脏数据残留 / 截断嫌疑，产出结构化报告。
 *
 * 四条 AI Prompt 链路剖面（契约基准：docs/运志/SPEC-20260730-PROMPT-CONTRACT）：
 *   - scriptwriter：剧本师导演 Prompt（ScriptwriterAgent，S-01~S-35）
 *   - standard：标准角色扮演 Prompt（DialoguePromptBuilder，N-01~N-32）
 *   - subjective：角色独白 Prompt（SubjectiveSensingService，U-01~U-10）
 *   - perception：角色感知 Prompt（CharacterAgent._generateThoughts，T-01~T-08，E3-PROMPT-FIX 方案②）
 *
 * 核心边界：
 *   - 哨点 = 外部校验规则，锚点只用既有段落标题，不向 Prompt 注入任何人工标记
 *   - 纯观测零干预：不修改任何 Prompt 拼接逻辑；审计失败静默降级，绝不阻塞对话
 *   - 条件段（C 级）：conditionMet 未知（context 未提供）时记 skipped，不误报
 *
 * 排查入口（若审计误报/漏报）：本文件 SENTINEL_RULES 与 SPEC 文档二/三/六节的对齐关系。
 *
 *
 * ★log 不删只归档（雷 2026-10-29）：日志是"找根据"的证据链，**只能 archive 不能 delete**；
 *   归档目录 `backend/logs/archive/<日期>-<批名>/`，README 记 HEAD/PID/时间窗。
 * ★B-5（2026-10-29）输入审计：本报告增 `present[]`（在场名单+source）与 `inputFacts[]`
 *   （`sentinels` 中 `present=true` 的段摘要）；`sentinels` 原字段保留不动。
 * @module services/promptAuditService
 */

'use strict';

const fs = require('fs');
const path = require('path');
const Logger = require('../utils/logger');

const AUDIT_LOG = path.join(__dirname, '..', 'logs', 'prompt-audit.log');

/**
 * Prompt 最小审计长度（字符）。
 * 低于此长度的 Prompt 视为内部预检/初始化消息，跳过完整哨点扫描，
 * 仅产出 { verdict: 'skipped', reason: 'prompt_too_short' } 报告。
 * 真实对话 Prompt 通常 > 500 字符；阈值设为 50 留足够安全边际。
 */
const MIN_PROMPT_LENGTH = 50;

/**
 * 哨点规则表（逐字对齐 SPEC-20260730-PROMPT-CONTRACT 二/三/六节）
 * level: M=必须 / C=条件 / O=可选；cond: context 中判定条件段的键名
 */
const SENTINEL_RULES = {
  scriptwriter: [
    { id: 'S-01', name: '导演定位', anchor: '你是一位舞台导演', level: 'M' },
    { id: 'S-02', name: '场景', anchor: '【场景】', level: 'M' },
    { id: 'S-03', name: '时辰', anchor: '时辰：', level: 'C', cond: 'hasGameTime' },
    { id: 'S-04', name: '天象', anchor: '天象：', level: 'C', cond: 'hasCelestial' },
    { id: 'S-05', name: '世界书', anchor: '【世界书·基础设定】', level: 'C', cond: 'hasWorldbook' },
    // ★★BATCHC1（2026-09-17·P3 反核 E-4 抓获后补）：【序章既定事实】段的生产"自动眼睛"。
    //   施工时只补了"测试面源码钉"，**审计面无锚** ⇒ 段一旦漏渲染（PC-3 式"jest 绿·生产缺段"）
    //   不会有任何哨点报警。★条件事实 `hasPrologueRecap` 与渲染门**同构**（门槛过 ⇒ 该段必在）。
    { id: 'S-49', name: '序章既定事实', anchor: '【序章既定事实】', level: 'C', cond: 'hasPrologueRecap' },
    { id: 'S-06', name: '六维时空', anchor: '【皇极经世书·六维时空】', level: 'C', cond: 'hasChronicle' },
    { id: 'S-07', name: '应物', anchor: '【皇极经世书·应物志', level: 'O' },
    { id: 'S-08', name: '八字', anchor: '【先天八字】', level: 'O' },
    { id: 'S-09', name: '核心记忆', anchor: '【核心记忆】', level: 'O' },
    { id: 'S-10', name: '角色感知', anchor: '【角色感知】', level: 'M' },
    // ★2027-01-01 修复 V2 静态假红：V2 契约（导演含 6.7 内心不互通条款）撤「内心：」改「欲言：」，门为「有合法 draft」而非 moodHint。
    //   保留 V1 主锚与主 cond 供 EMERGENCE_CONTRACT_V2=off 回退与历史离线重放逐字旧判；altVariant 由 audit() 按 prompt 文本特征自动选用。
    {
      id: 'S-11', name: '独白', anchor: '  内心：', level: 'C', cond: 'hasAnyMoodHint',
      altVariant: { marker: '6.7 内心不互通与台词归属', anchor: '  欲言：', cond: 'hasAnyScriptDraft' }
    },
    { id: 'S-12', name: '跨角色共鸣', anchor: '【跨角色共鸣】', level: 'C', cond: 'hasCrossResonance' },
    { id: 'S-13', name: '冷层场景记忆', anchor: '【冷层场景记忆】', level: 'C', cond: 'hasColdMemory' },
    { id: 'S-14', name: '玩家输入', anchor: '【玩家输入】', level: 'M' },
    { id: 'S-15', name: '导演指令', anchor: '【导演指令】', level: 'M' },
    { id: 'S-16', name: '输出格式契约', anchor: '【输出格式契约】', level: 'M' },
    // SPRINT-32-P2：角色生活段（消费暗卫反审 F2：新段落须登记哨点）
    // ★B3（TD-20261127-ACTORLIFE §十二.2-D）：cond 改 `hasArrivalHints`——
    //   与 `ScriptwriterAgent._buildScriptPrompt` 渲染门同构（在场角色只出「来路」一行）；
    //   旧 `hasOffstage`（movements/couplings/activities）B3 起不再进在场导演（留 Q5），
    //   cond 同步改，禁"哨点报有、段不出"。锚点不变（不新增段落）。
    { id: 'S-17', name: '角色生活', anchor: '【角色生活】', level: 'C', cond: 'hasArrivalHints' },
    // 2026-08-03：玩家身份段（剧本师此前无玩家锚点，AI 向在场角色借姓喊「陆师兄」）
    { id: 'S-18', name: '玩家身份', anchor: '【玩家】', level: 'C', cond: 'hasUserCharacter' },
    // 2026-08-03：玩家八字段（QMZ-20260803-002，与 NPC 统一标准）
    { id: 'S-19', name: '玩家八字', anchor: '【先天八字·玩家】', level: 'O' },
    // 2026-08-06：导演编排账本·上一幕段（TD-P1-20260806，雷定音编号顺延 S-20）
    { id: 'S-20', name: '导演上一幕段', anchor: '【上一幕】', level: 'C', cond: 'hasLedger' },
    // 2026-08-06：方向B 角色实时感知段（SPRINT-34-THOUGHTS）
    // TD-P3P2 工序 P3-2（2026-08-10 雷定音）：contentMin 实内容校验——
    // 锚点「此刻：」为行内锚点（contentInline），只查存在性会放过「此刻：」空壳，
    // 与 U-03 场景段同模式补实内容下限（防 AI 输出变体 length=3 异常空壳过关）。
    // ★2027-01-01 同 S-11：V2 下角色 thoughts.present 以「神态：」渲染（原「此刻：」仅 V1 渲染），门与 V2 渲染门逐字同构（hasAnyScriptPresent）。
    {
      id: 'S-21', name: '角色实时感知', anchor: '此刻：', level: 'C', cond: 'hasAnyThoughts', contentMin: 10, contentInline: true,
      altVariant: { marker: '6.7 内心不互通与台词归属', anchor: '  神态：', cond: 'hasAnyScriptPresent' }
    },
    // 2026-08-12：SPRINT-39-CONDBEAD 辰珠记忆三件套（TD-P39P2 双链路渲染验收）
    // 她的记忆（导演）：分层渲染（辰珠→日/月/年珠），slice(0,5) 裁剪。
    // 只做存在性检查（C 级）——导演格式「她的记忆：」为空标题行、条目在后续 `  - [卦]...` 行，
    // contentInline 会误报空壳；存在性检查即可暴露「有记忆数据却未渲染」（QMZ-20260812-001 数据门对照）
    { id: 'S-22', name: '她的记忆', anchor: '  记忆：', level: 'C', cond: 'hasSelfBeads' },
    // ★TD-20261115-VOICE-WM（令 §三之补③ R-5）：近日传音（导演）——当日工作记忆段（条件段·空则不出）。
    //   cond 与渲染门同构（WM 命中数>0 ⇒ writeScript 预取有产物 ⇒ 主对话人块内必渲染）
    { id: 'WM-近日传音', name: '近日传音', anchor: '【近日传音】', level: 'C', cond: 'hasVoiceWorkingMemory' },
    // ★TD-20261228-VOICE-TIMESEQ-2（批2）：往日传音（跨日传音日结）——条件段·cond 与各面注入门同构（hasVoiceDayDigest）
    { id: 'WM-往日传音', name: '往日传音', anchor: '【往日传音】', level: 'C', cond: 'hasVoiceDayDigest' },
    // 此地旧事（导演）：场景通道故地重游（共享珠客观记忆 + 近日日珠），单行渲染含内容 → contentInline 实内容校验
    { id: 'S-23', name: '此地旧事', anchor: '此地旧事：', level: 'C', cond: 'hasSceneBeads', contentMin: 1, contentInline: true },
    // 共振穿透标记（导演）：recalledByResonance 穿透珠渲染「（此刻想起 X 日前——）」——
    // 验证「此刻想起」而非「一直记得」句式（E-5 验收）；slice 裁剪致标记丢失会暴露 V0 已知限制
    { id: 'S-24', name: '共振穿透标记', anchor: '此刻想起', level: 'C', cond: 'hasRecalledByResonance' },
    // TD-P40P3（2026-08-13 雷定音）：月/年视角渲染哨点（分布式凝练 Phase 4 消费门，同 S-22 模式）——
    // 数据门 hasSelfBeadsMonth/hasSelfBeadsYear（有她的月/年视角该渲染），渲染门 ·月）/·年）层级标记
    // ★★TD-20260916-QIANLONG-TIMEFIX S2③：锚表**必须与层级标签全表等宽** ——
    //   旧锚只列 `·月）`/`·年）`，而修复后 **世/运/会/元**（layer 5~8）不再误标「年」而是各自的字
    //   ⇒ 运/世级视角渲染出来时，本哨点会**有条件却认不出**（假缺席）。现补齐六档（月/年/世/运/会/元）。
    { id: 'S-27', name: '月/年/世/运视角渲染', anchors: ['·月）', '·年）', '·世）', '·运）', '·会）', '·元）'], level: 'C', condAny: ['hasSelfBeadsMonth', 'hasSelfBeadsYear'] },
    // YAO-DIR-01 哨点先行（2026-08-23 雷定音「先把哨点都埋好」）：导演路径爻变消费面断层监护——
    // cond 事实源=存档级（auditFacts.hasAnyHoutianEvidence，感知层 CharacterAgent 读 houtian/yaoHistory 透出），
    // 非珠上快照（旧判据恒 false 无声）。修复前恒 absent 仅记录（有声缺席），断流点接通后转 C 级。
    { id: 'S-29', name: '爻位演化（导演）', anchor: '爻位演化：', level: 'C', cond: 'hasAnyHoutianEvidence' },   // 2026-08-24 批次B：断流点B接通（实算渲染）→ O 转 C 硬门
    // ★A-27（2026-10-23）：S-30“后天形相（导演）”是**规则孤儿**——导演链从未实现该行；
    //   S-29 已覆盖“爻位演化”、S-35 已覆盖“后天显影全文”，再补一行只会重复。
    //   ⇒ 显式退役：保留规则可见（status=skipped + retiredReason），不沉默删除；standard 链 N-29/N-30 不受影响。
    { id: 'S-30', name: '后天形相（导演）', anchor: '后天形相', level: 'O', cond: 'hasAnyHoutianEvidence', retired: true, retiredReason: '导演链无此段；S-29/S-35 已覆盖，显式退役（A-27）' },
    // YAO-DIR-EMOTION 哨点（2026-08-24 雷定调「剧本师给数据没给鼓点节拍」+ 雷指令「把哨点做好」）：
    // S-31 本场节拍段=锣鼓经当前拍——恒渲染段（_buildScriptPrompt 每轮必推，M 级=缺失即渲染 bug）
    { id: 'S-31', name: '本场节拍（导演）', anchor: '【本场节拍】', level: 'M' },
    // S-32 上一幕高潮行——cond=hasLedgerClimax（账本 last.climax 非空即有数据），C 级=有高潮数据必须渲染
    { id: 'S-32', name: '上一幕高潮（导演）', anchor: '上一幕高潮：', level: 'C', cond: 'hasLedgerClimax' },
    // S-33 被冷落/主导行——O 级观测（中文名化已修，人工核验走 TEST-GUIDE D-验7）
    { id: 'S-33', name: '冷落/主导行（导演）', anchor: '被冷落：', level: 'O', cond: 'hasLedgerUnderplayed' },
    // ★★D 批 B-3（⑤叙事账本 · R-8）：S-51【上一程】段哨点 ——
    //   cond=`hasLedgerJourneys`（auditFacts 与 generateResponse 白名单同批补，R-8 三件套），
    //   与渲染门 `ledger.journeys.length` **逐字同构**；无程 ⇒ 不渲染且 cond=false（不误报）。
    { id: 'S-51', name: '上一程（导演）', anchor: '【上一程】', level: 'C', cond: 'hasLedgerJourneys' },
    // YAO-CTX-20260824（雷定音「导演需要上下文（动作连续）」）：S-34 上一息结局段——
    // 开放共享珠有息（prevBeat 非空）必须渲染【上一息结局】段（导演动作衔接锚）；缺失=渲染 bug
    { id: 'S-34', name: '上一息结局（导演）', anchor: '【上一息结局】', level: 'C', cond: 'hasPrevBeat' },
    // E3-PROMPT-FIX 方案③（2026-08-26 雷定音 Q3）：S-35 后天显影行——与 S-29 同 cond 同源
    // （dialogueService `hasAnyHoutianEvidence` 数据门（原 :553/:1189）已有，零新数据链）：有 houtian 证据就必须渲染
    // 「爻位演化」+「后天显影」双行；缺=渲染 bug（C 级硬门）。
    // ★A-27（2026-10-23）：drift ≠ manifestation；S-35 只该在**有显影全文**时要求渲染。
    //   否则 driftHistory 有、manifestations 空（日/月复核前合法态）会恒 error，变成假报警。
    { id: 'S-35', name: '后天显影（导演）', anchor: '后天显影：', level: 'C', cond: 'hasAnyHoutianManifestation' },
    // S-28（contentMin，同 S-21 行内模式）：月/年视角实内容校验——标记在而内容空壳 → warn
    { id: 'S-28', name: '月/年视角实内容', anchors: ['·月）', '·年）', '·世）', '·运）', '·会）', '·元）'], level: 'O', condAny: ['hasSelfBeadsMonth', 'hasSelfBeadsYear'], contentMin: 10, contentInline: true }
    ,
    // TD-YAOENGINE-CONTEXT-AGG（2026-08-27 雷定音 Q1，红线「哨点同批落地」）：
    // S-36 当前对话息序段——当前流有对话珠（hasSceneDialogue）必须渲染【当前对话息序】，
    // 缺失=渲染门失灵（C 级硬门，与 S-34 上一息结局同模式）
    // （★SURGE-20260920-B1 段名随「对话流」语义改·原【本场景息序】·雷定音 2026-09-20）
    { id: 'S-36', name: '当前对话息序（导演）', anchor: '【当前对话息序】', level: 'C', cond: 'hasSceneDialogue' },
    // TD-QIANLONG-A（2026-08-31）：她的来路哨点——潜龙珠过去态渲染（导演面·cond 与 dialogueService 数据门同构）
    { id: 'S-48', name: '她的来路（导演）', anchor: '  来路：', level: 'C', cond: 'hasQianlongRoad' },
    // ★★P2-A（QIXI-20261021 · P1 锁位清单第 16 项 / CQ-05·CQ-11）：S-50【同行来路】——
    //   到达来路段的"自动眼睛"：有 `journeyHandoff`（来路包）就必须渲染【同行来路】段；
    //   缺失 = 渲染门失灵（C 级硬门，与 S-34 上一息结局 / S-36 当前对话息序同模式）。
    //   ★P2-A 只埋哨点、不造段：`journeyHandoff` 当前 0 处（P1 §三-1）⇒ cond 恒 false ⇒ skipped
    //     （不误报）；P2-D 渲染口一落（`WorldLayerRenderer._renderMovementRoad`），同一哨点自动开眼。
    //   ★数据门 `hasJourneyHandoff` 由 `dialogueService.buildPrompt` 两处 `auditFacts` 透出（见白名单）。
    { id: 'S-50', name: '同行来路（导演）', anchor: '【同行来路】', level: 'C', cond: 'hasJourneyHandoff' },
    // ★TD-20261026-S0A：场景六爻·内部深度（导演链消费侧"眼睛"·与 N-33 同锚）
    //   O 级无 cond ⇒ 有段 present / 无段 absent，不告警（默认 off ⇒ 存量档恒 absent，零噪音）。
    { id: 'S-52', name: '场景六爻内部（导演）', anchor: '【场景六爻·内部深度】', level: 'O' },
    // ★★MEMORY-SEG P2（D-14 · 2026-12-13）：S-58「她记得的事」（导演）——
    //   锚 = 嵌套行内块 `她记得的事：`（非顶层段，故**不进** `SECTION_NAMES_AFTER_ROLE_PERCEPTION`）；
    //   cond = `hasRememberedAnchors`（值 = **渲染后**可渲染条数 > 0，与渲染门同构）。
    //   ★三件套同批：本表 + 两处 `auditFacts` + 白名单（`prologue-recap.test.js` 三-e/四-d 的免费守门人）。
    //   ★contentMin: 1 = 防"空段头"（C 级：有锚却只出标题不出条目 ⇒ 报 warn）。
    { id: 'S-58', name: '她记得的事', anchor: '  记得的事：', level: 'C', cond: 'hasRememberedAnchors', contentMin: 1 }
  ],
  standard: [
    { id: 'N-01', name: '系统定位', type: 'firstSegment', level: 'M' },
    { id: 'N-02', name: '世界书', anchor: '【世界书·基础设定】', level: 'C', cond: 'hasWorldbook' },
    // ★★BATCHC1（2026-09-17·P3 反核 E-4）：标准链的【序章既定事实】哨点（与导演面 S-49 同锚同条件）
    { id: 'N-49', name: '序章既定事实', anchor: '【序章既定事实】', level: 'C', cond: 'hasPrologueRecap' },
    { id: 'N-03', name: '当前时空', anchor: '【当前时空】', level: 'C', cond: 'hasSaveContext' },
    { id: 'N-04', name: '天象', anchor: '【天象】', level: 'C', cond: 'hasCelestial' },
    { id: 'N-05', name: '八字', anchor: '【先天八字】', level: 'O' },
    { id: 'N-06', name: '六维时空', anchor: '【皇极经世书·六维时空】', level: 'O' },
    { id: 'N-07', name: '场景志', anchor: '【皇极经世书·场景志】', level: 'O' },
    // ★★P2-A 埋 N-08；★★P2-D 起**改锚到【同行来路】**（旧【移动辰珠】段已删，由单模板取代）：
    //   病（P2-A 时）：N-08 锚【移动辰珠】+ cond hasMovementBead —— P2-D 删旧段后若不同批改，
    //     就会"有移动珠但必缺段"永久 fail（假红）。
    //   现：standrad 链的渲染门 = `_appendSaveContext` 的 `renderSection('movementRoad', sc)`
    //     ⇒ 数据门与渲染门同构：**有 `journeyHandoff` 就必须渲染【同行来路】**；无 ⇒ skipped。
    { id: 'N-08', name: '同行来路（标准）', anchor: '【同行来路】', level: 'C', cond: 'hasJourneyHandoff' },
    { id: 'N-09', name: '应物', anchor: '【皇极经世书·应物志', level: 'O' },
    { id: 'N-10', name: '场域共振', anchor: '【爻象侧写·场域共振】', level: 'C', cond: 'hasXiangResonance' },
    { id: 'N-11', name: '角色感知', anchor: '【角色感知】', level: 'C', cond: 'hasCurrentMoodHint' },
    // ★B3（令 §十二.2-C）：N-12 cond `hasOtherMoodHint` 已去掉 offstage 判定——
    //   标准路径「同行者状态」只留 moodHint（旧观外 bits 来自/曾与/正在 已移除），门与渲染同构。
    { id: 'N-12', name: '同行者状态', anchor: '同行者状态：', level: 'C', cond: 'hasOtherMoodHint' },
    { id: 'N-13', name: '象场感应', anchor: '【🌀 象场感应】', level: 'O' },
    { id: 'N-14', name: '场景感应', anchor: '【🏛️ 场景感应】', level: 'O' },
    { id: 'N-15', name: '核心记忆', anchor: '【核心记忆】', level: 'O' },
    { id: 'N-16', name: '历史精炼', anchor: '【历史精炼】', level: 'O' },
    { id: 'N-17', name: '当前对话', anchor: '【当前对话】', level: 'O' },
    { id: 'N-18', name: '玩家角色', anchor: '【玩家角色】', level: 'C', cond: 'hasUserCharacter' },
    { id: 'N-19', name: '当前/在场角色', anchors: ['【当前角色】', '【在场角色】'], level: 'M' },
    { id: 'N-20', name: '用户输入', anchor: '【用户输入】', level: 'M' },
    { id: 'N-21', name: '输出要求', anchor: '【输出要求】', level: 'M' },
    // 2026-08-03：玩家八字段（QMZ-20260803-002，与 NPC 统一标准）
    { id: 'N-22', name: '玩家八字', anchor: '【先天八字·玩家】', level: 'O' },
    // 2026-08-03：玩家观法约束段（QMZ-20260803-003，与 NPC 统一标准 buildObservationPromptCard）
    { id: 'N-23', name: '玩家观法约束', anchor: '【大荒九丘·观法约束】', level: 'O' },
    // 2026-08-12：SPRINT-39-CONDBEAD 她的记忆（标准）——TD-P39P2 双链路记忆对齐验收。
    // 2026-08-13（QMZ-20260813-003）：standard 对齐导演链改为「她的记忆：」空标题行 + `  - [卦]（相对时间）摘要`
    // 列表（与 S-22 同格式）→ 去掉 contentInline（行内锚点会误报空壳），改用段落锚点 + contentMin 实内容校验。
    { id: 'N-24', name: '她的记忆', anchor: '  记忆：', level: 'C', cond: 'hasSelfBeads', contentMin: 1 },
    // ★TD-20261115-VOICE-WM（令 §三之补③ R-5）：近日传音（标准）——当日工作记忆段（条件段·空则不出）。
    //   cond 与渲染门同构（WM 命中数>0 ⇒ buildPrompt 预取挂 sc.voiceWm ⇒ 必渲染）
    { id: 'WM-近日传音', name: '近日传音', anchor: '【近日传音】', level: 'C', cond: 'hasVoiceWorkingMemory' },
    // ★TD-20261228-VOICE-TIMESEQ-2（批2）：往日传音（跨日传音日结）——条件段·cond 与各面注入门同构（hasVoiceDayDigest）
    { id: 'WM-往日传音', name: '往日传音', anchor: '【往日传音】', level: 'C', cond: 'hasVoiceDayDigest' },
    // TD-QIANLONG-A（2026-08-31）：她的来路（标准）——与 N-24 同形（潜龙珠过去态渲染·standard 面）
    { id: 'N-48', name: '她的来路', anchor: '  来路：', level: 'C', cond: 'hasQianlongRoad', contentMin: 1 },
    // TD-P40P3（2026-08-13）：standard 月/年视角哨点（与导演 S-27/S-28 同构，N-24 哨点锚点同步）
    { id: 'N-27', name: '月/年视角渲染', anchors: ['·月）', '·年）', '·世）', '·运）', '·会）', '·元）'], level: 'C', condAny: ['hasSelfBeadsMonth', 'hasSelfBeadsYear'] },
    { id: 'N-28', name: '月/年视角实内容', anchors: ['·月）', '·年）', '·世）', '·运）', '·会）', '·元）'], level: 'O', condAny: ['hasSelfBeadsMonth', 'hasSelfBeadsYear'], contentMin: 10, contentInline: true },
    // TD-YAOCHAIN-P0（2026-08-20 雷定音「P0 施工记得埋哨点」）：段14 后天形相复活哨点——
    // 存档级 yaoHistory 末条存在（charYaoLastChange）就该渲染【大荒九丘·后天形相】；
    // 该段自 SPRINT-30 起从未被审计（死段无锚点），复活后必须有自动眼睛（消费岗 WARNING-2）
    { id: 'N-29', name: '后天形相', anchor: '【大荒九丘·后天形相】', level: 'C', cond: 'hasYaoLastChange', contentMin: 1 },
    // TD-YAOCHAIN-P3（2026-08-21）：段14 形相比例行哨点——有 houtian 漂移（hasHoutianDrift）就该渲染
    // 「后天形相：」比例行（只注当前偏移+基线）；锚点带冒号与 N-29 段标题区分，防误报
    { id: 'N-30', name: '后天形相-比例行', anchor: '后天形相：', level: 'C', cond: 'hasHoutianDrift', contentMin: 4 },
    // TD-YAOCHAIN-P3（2026-08-21）：缘相后天段——有 houtian 漂移就该渲染「后天爻态偏移」（单端触发）
    { id: 'N-31', name: '缘相-后天段', anchor: '后天爻态偏移', level: 'C', cond: 'hasHoutianDrift', contentMin: 1 },
    // TD-YAOCHAIN-P3 ★2A（2026-08-22）：经历珠-面板消费登记位——锚点=面板容器 DOM id
    // #character-experiences。注意：prompt 审计通道无 panelFetchedBeads 数据源（恒 skipped
    // 「条件未知不判定」，O 级零噪音）；本哨点是「面板应消费后端珠」的契约登记位，
    // 消费实证走生产针「经历-面板消费」（chronicle.js /experiences/panel → guanwai-probes.log）
    { id: 'N-32', name: '经历珠-面板消费', anchor: 'character-experiences', level: 'O', cond: 'panelFetchedBeads' },
    // ★TD-20261026-S0A（雷 2026-10-26）：场景六爻·内部深度（当前场景自身六观·作者开关）
    //   O 级 = 无 cond：有段则 present、无段则 absent，**不告警**（默认 off ⇒ 存量档恒 absent，零噪音）。
    { id: 'N-33', name: '场景六爻内部', anchor: '【场景六爻·内部深度】', level: 'O' },
    // ★★MEMORY-SEG P2（D-14 · 2026-12-13）：N-50「她记得的事」（标准）——与 S-58 同锚同 cond 同口径。
    //   嵌套行内块（非顶层段）⇒ 段界与段序不受影响；条件事实与渲染门同构（三件套同批落地）。
    { id: 'N-50', name: '她记得的事', anchor: '  记得的事：', level: 'C', cond: 'hasRememberedAnchors', contentMin: 1 }
  ],
  subjective: [
    { id: 'U-01', name: '内心定位', anchor: '的内心。以第一人称写一段内心活动', level: 'M' },
    { id: 'U-02', name: '无对话约束', anchor: '不要对话，不要动作描写', level: 'M' },
    // TD-QMZ-1677FIX 问题A④：U-03 升级实内容校验——此前只查【场景】标题存在（空场景 length=6 判 ok），
    // 事故实证：空场景 + 无共振 + 无人设 → AI 零约束幻觉源石世界观（2026-08-10 mem_1786335694314_9084）
    { id: 'U-03', name: '场景', anchor: '【场景】', level: 'M', contentMin: 1 },
    { id: 'U-04', name: '共振', anchor: '【共振】', level: 'M' },
    { id: 'U-05', name: '爻位演化', anchor: '【爻位演化】', level: 'C', cond: 'hasNarrativeArc' },
    { id: 'U-06', name: '冷层记忆', anchor: '【冷层记忆】', level: 'C', cond: 'hasDrillMemories' },
    { id: 'U-07', name: '玩家说', anchor: '【玩家说】', level: 'M' },
    { id: 'U-08', name: '我此刻的感受', anchor: '【我此刻的感受】', level: 'M' },
    // TD-QMZ-1677FIX 问题A④：U-09 人设哨点——主观感知链曾无人设约束（AI 幻觉事故根因），
    // system 必须注入【人设】段（SubjectiveSensingService 已注入角色所属/卦象/说话风格）
    { id: 'U-09', name: '人设锚点', anchor: '【人设】', level: 'M' },
    // 2026-08-12：SPRINT-39-CONDBEAD 独白读气血（TD-P39P0）——【对话气血】段注入，
    // 有开放对话珠且她在场时注入原文（SubjectiveSensingService `_generateReasoning` 的【对话气血】注入门·原 :267）。
    // 存在性检查（C 级）暴露「有气血数据却降级未注入」（P0 竞态空窗的审计面）
    { id: 'U-10', name: '对话气血', anchor: '【对话气血】', level: 'C', cond: 'hasDialogueFlesh' },
    // ★TD-20261115-VOICE-WM（令 §三之补③ R-5）：近日传音（独白）——当日工作记忆段（条件段·空则不出）。
    //   cond 与注入门同构（voiceWmCount>0 ⇒ 段必在；0=空线/降级 → skipped 不误报）
    { id: 'WM-近日传音', name: '近日传音', anchor: '【近日传音】', level: 'C', cond: 'hasVoiceWorkingMemory' },
    // ★TD-20261228-VOICE-TIMESEQ-2（批2）：往日传音（跨日传音日结）——条件段·cond 与各面注入门同构（hasVoiceDayDigest）
    { id: 'WM-往日传音', name: '往日传音', anchor: '【往日传音】', level: 'C', cond: 'hasVoiceDayDigest' },
    // 98-雨谜 刀A TEST 锚（2026-08-30）：独白链天气行哨点——与 S-04/N-04 同族（cond: hasCelestial）。
    // 数据门 hasCelestial=weather 或 celestial.hexagram 任一存在（SubjectiveSensingService audit
    // context 透出，与 weatherLines 注入门同构）；锚点对 ['天气：','天象：'] 任一在场即 present——
    // 范式值空不硬造：weather 空而 celestial 在时只渲「天象：」行，单锚「天气：」会误报，
    // 故双锚与数据门同族对齐（98 档 TEST 锚 1；SPEC 六节 U-11 同步登记）
    { id: 'U-11', name: '天气行', anchors: ['天气：', '天象：'], level: 'C', cond: 'hasCelestial' }
  ]
  ,
  // E3-PROMPT-FIX 方案②（2026-08-26 雷定音 Q2）：感知链独立审计路径（第四链路，T 组）——
  // 感知层是九为色主注入点（medium 卡每轮注入，CharacterAgent._generateThoughts），
  // 此前零审计（最大盲区，缺陷B）；独立成链与 scriptwriter/standard/subjective 平级，好侦察好定位。
  perception: [
    // T-01 锚点取 system 恒定子串（CharacterAgent `_generateThoughts` 的 system 定位行（原 :408）`你是${name}的内心（${hexagram||'未知卦象'}）`，恒含「的内心（」）
    { id: 'T-01', name: '内心定位', anchor: '的内心（', level: 'M' },
    { id: 'T-02', name: '角色身份', anchor: '【角色身份】', level: 'M' },
    { id: 'T-03', name: '九为色合成视图', anchor: '【后天变爻·九为色】', level: 'C', cond: 'hasHoutianEvidence' },
    { id: 'T-04', name: '当前卦爻辞', anchor: '【当前卦爻辞】', level: 'C', cond: 'hasHoutianEvidence' },
    { id: 'T-05', name: '玩家说', anchor: '【玩家说】', level: 'M' },
    { id: 'T-06', name: '上一息感受', anchor: '【你上一息的感受】', level: 'C', cond: 'hasMoodHint' },
    { id: 'T-07', name: 'JSON契约', anchor: '严格按 JSON 输出', level: 'M' },
    // HJVP2.2 消费补刀（2026-08-30，95 档 T3）：氛围行条件哨点——sceneContext.atmosphere 非空 ⇒
    // prompt 必含【场景】段（锚点=既有段标题零注入；此前 T 组无氛围哨点，感知链渲染门收窄
    // 致断链静默——thought-prompts.log 恒零「；此刻」无哨点可告）。数据门 hasAtmosphere 由
    // CharacterAgent audit context 透出（与 hasMoodHint 同构 trim 判）。
    { id: 'T-08', name: '场景氛围行', anchor: '【场景】', level: 'C', cond: 'hasAtmosphere' }
  ]
};

class PromptAuditService {

  /**
   * 【角色感知】之后可能出现的合法段落名（QMZ-20260731-001 方案甲）
   * 按 ScriptwriterAgent._buildScriptPrompt 实际产出 + SPEC 契约转写。
   * 只认已知段落名——selfBead.summary 里的【dialogue】等污染字样不再截断边界。
   */
  static SECTION_NAMES_AFTER_ROLE_PERCEPTION = [
    '【跨角色共鸣】', '【角色生活】', '【冷层场景记忆】', '【玩家输入】',
    '【导演指令】', '【输出格式契约】', '【天地纪事】',
    '【天象变迁链】', '【场域共振】'
  ];

  /**
   * 从 fromIndex 起找下一个「已知段落名」的位置；无则返回 prompt.length
   */
  static _findSectionEnd(prompt, fromIndex, knownNames) {
    let earliest = prompt.length;
    for (const name of knownNames) {
      const idx = prompt.indexOf(name, fromIndex);
      if (idx !== -1 && idx < earliest) earliest = idx;
    }
    return earliest;
  }

  /**
   * 哨点审计（零 AI，纯字符串扫描）
   * @param {Object} params
   * @param {String} params.prompt - 最终发送给 AI 的完整 Prompt
   * @param {String} params.path - 'scriptwriter' | 'standard' | 'subjective'
   * @param {String} [params.mode] - 'scene' | 'single'
   * @param {Object} [params.context] - 条件段判定事实（saveId/gameId/presentCount/hasXxx/tokenBudget）
   * @returns {Object} 审计报告（格式见 SPEC 第五节）
   */
  static audit({ prompt = '', path: promptPath = 'standard', mode = 'single', context = {} }) {
    const rules = SENTINEL_RULES[promptPath] || [];
    const warnings = [];
    const sentinels = [];
    const directorTrace = {
      requestedScriptwriterMode: context.requestedScriptwriterMode === true,
      modeSource: context.modeSource || 'legacy_default',
      effectiveMode: context.effectiveMode || mode,
      effectivePath: context.effectivePath || promptPath,
      fallbackReason: context.fallbackReason ?? null
    };
    const directorFallback = directorTrace.requestedScriptwriterMode && directorTrace.effectivePath !== 'scriptwriter'
      ? {
        id: 'DIRECTOR-FALLBACK', name: '请求导演但实际回退', level: 'M', present: true, status: 'error',
        reason: directorTrace.fallbackReason || 'scriptwriter_error:unknown'
      } : null;

    // 最小长度保护：内部预检/初始化消息（如 AI 轮询的 6 字符提示词）不触发完整哨点扫描
    if (prompt.length < MIN_PROMPT_LENGTH) {
      const shortSentinels = [{ id: 'SHORT', name: 'ShortPrompt', level: 'M', present: false, status: 'skipped', reason: `Prompt 过短（${prompt.length} < ${MIN_PROMPT_LENGTH} 字符），跳过审计` }];
      if (directorFallback) shortSentinels.push(directorFallback);
      return {
        ts: new Date().toISOString(),
        saveId: context.saveId || null, gameId: context.gameId || null,
        path: promptPath, mode,
        ...directorTrace,
        promptLength: prompt.length,
        present: [],
        inputFacts: [],
        sentinels: shortSentinels,
        warnings: directorFallback ? [`DIRECTOR-FALLBACK：${directorFallback.reason}`] : [],
        verdict: directorFallback ? 'fail' : 'skipped'
      };
    }

    for (const ruleDef of rules) {
      // 规则变体（如导演 V1/V2 契约段名演进）：最终 prompt 含变体 marker 时以 altVariant 覆盖 anchor/cond 等字段；
      // 纯审计判定层映射，不修改传入 prompt 一个字节，未声明 altVariant 的规则行为零变化。
      const rule = (ruleDef.altVariant && ruleDef.altVariant.marker && prompt.includes(ruleDef.altVariant.marker))
        ? { ...ruleDef, ...ruleDef.altVariant }
        : ruleDef;
      // ★A-27：显式退役规则不参与“条件满足即缺段”的误报；保留一条 skipped 可见记录。
      if (rule.retired) {
        sentinels.push({
          id: rule.id, name: rule.name, level: rule.level, present: false,
          status: 'skipped', retired: true, reason: rule.retiredReason || '显式退役'
        });
        continue;
      }
      // TD-P40P3：condAny 多数据门任一满足（月/年视角哨点 hasSelfBeadsMonth/hasSelfBeadsYear）——
      // 任一 true → true；全 undefined → undefined（条件未知不判定）；否则 false
      let conditionMet;
      if (rule.cond) {
        conditionMet = context[rule.cond];
      } else if (rule.condAny) {
        const vals = rule.condAny.map(k => context[k]);
        conditionMet = vals.some(v => v === true) ? true : (vals.every(v => v === undefined) ? undefined : false);
      }
      let present;
      if (rule.type === 'firstSegment') {
        present = !!(prompt.split('\n').find(l => l.trim()));
      } else {
        const anchors = rule.anchors || [rule.anchor];
        present = anchors.some(a => prompt.includes(a));
      }

      let status = 'ok';
      let reason;
      if (!present) {
        if (rule.level === 'M') {
          status = 'error'; reason = '必须段缺失';
        } else if (rule.level === 'C') {
          if (conditionMet === true) { status = 'error'; reason = '条件满足但段落缺失'; }
          else if (conditionMet === undefined) { status = 'skipped'; reason = '条件未知，不判定'; }
          else { status = 'skipped'; reason = '条件不满足，应缺省'; }
        } else {
          status = 'absent'; // O 级：数据驱动缺省，仅记录
        }
      }

      const entry = { id: rule.id, name: rule.name, level: rule.level, present, status };
      if (rule.cond || rule.condAny) entry.conditionMet = conditionMet;
      // TD-P40P3：anchors 复数形态也进入长度/contentMin 计算（S-27/S-28/N-27/N-28 月/年视角哨点）
      if (present && (rule.anchor || rule.anchors)) {
        const anchor = rule.anchors ? rule.anchors.find(a => prompt.includes(a)) : rule.anchor;
        entry.length = this._sectionLength(prompt, anchor);
        // TD-QMZ-1677FIX 问题A④：contentMin 实内容校验——段标题存在但内容为空时降级 warn
        // （事故实证：空场景 length=6 此前判 ok，AI 零约束幻觉源石世界观）
        // TD-P3P3 工序 P3-2（2026-08-10 雷定音）：contentInline 行内锚点支持——S-21「此刻：」
        // 锚点取该行到行尾的内容（不含跨角色块的后续行），与 U-03 段落锚点（取到下一个【）区分。
        if (rule.contentMin !== undefined) {
          const idx = prompt.indexOf(anchor);
          const rawContent = rule.contentInline
            ? prompt.slice(idx + anchor.length, prompt.indexOf('\n', idx + anchor.length) === -1 ? prompt.length : prompt.indexOf('\n', idx + anchor.length))
            : (() => {
                const next = prompt.indexOf('【', idx + anchor.length);
                return prompt.slice(idx + anchor.length, next === -1 ? prompt.length : next);
              })();
          const contentLen = rawContent.replace(/\s/g, '').length;   // 去空白后实内容长度
          if (contentLen < rule.contentMin) {
            status = 'warn';
            entry.status = status;
            entry.reason = `段内容过短（${contentLen} 字符，需 ≥ ${rule.contentMin}）`;
            warnings.push(`${rule.id} ${rule.name}：${entry.reason}`);
          }
        }
      }
      if (reason) entry.reason = reason;
      if (status === 'error') warnings.push(`${rule.id} ${rule.name}：${reason}`);
      sentinels.push(entry);
    }

    // === 通用健康校验（SPEC 第四节） ===
    // 1. 脏数据字面残留（null 易误伤叙事文本，仅查 undefined 与 [object Object]）
    if (/undefined|\[object Object\]/.test(prompt)) {
      warnings.push('HEALTH-1：Prompt 含 undefined/[object Object] 字面残留');
      sentinels.push({ id: 'HEALTH-1', name: '脏数据残留', level: 'M', present: true, status: 'error', reason: 'undefined/[object Object] 残留' });
    }
    // 2. 连续空段落（≥3 个空行 = 拼接空洞）
    if (/\n\s*\n\s*\n\s*\n/.test(prompt)) {
      warnings.push('HEALTH-2：存在连续 3 个以上空段落（拼接空洞）');
      sentinels.push({ id: 'HEALTH-2', name: '空段连环', level: 'M', present: true, status: 'error', reason: '连续空段落' });
    }
    // 3. 截断嫌疑：任一行以 ASCII '...' 结尾（QMZ-20260730-011 后拼接层不应再产生）
    if (/^.*\.\.\.$/m.test(prompt)) {
      warnings.push('HEALTH-3：存在以 ... 结尾的行（截断嫌疑）');
      sentinels.push({ id: 'HEALTH-3', name: '截断嫌疑', level: 'O', present: true, status: 'warn', reason: '... 结尾行' });
    }
    // 4. 长度超预算（粗估：中文场景 1 token ≈ 2 字符，超出即报）
    if (context.tokenBudget && (prompt.length / 2) > context.tokenBudget) {
      warnings.push(`HEALTH-4：Prompt 估算 token（${Math.round(prompt.length / 2)}）超预算 ${context.tokenBudget}`);
      sentinels.push({ id: 'HEALTH-4', name: '长度超预算', level: 'M', present: true, status: 'error', reason: '估算超 tokenBudget' });
    }
    // 5. 剧本师路径角色块数校验（S-10 扩展：◆ 块数应等于在场角色数）
    // 注意：只在【角色感知】段落范围内计数——冷层场景记忆的「◆ xx 在此地的原始感受」
    // 分组行也含 ◆（ScriptwriterAgent `_injectColdSceneMemory` 的「◆ …在此地的原始感受」分组行·原 :120），全 Prompt 计数会误报
    // （2026-07-30 实测 mem_1785420880385_6054：4 角色误报为 6）
    // QMZ-20260731-001（方案甲）：段落边界用「已知合法段落名列表」判定——
    // 此前用 indexOf('【') 找边界，selfBead.summary 内的【dialogue】等污染字样
    // 会把边界提前截断（4 角色只数到 1）。只认 SPEC 契约里的合法段落名。
    if (promptPath === 'scriptwriter' && context.presentCount) {
      const secStart = prompt.indexOf('【角色感知】');
      let blockCount = 0;
      if (secStart !== -1) {
        const section = prompt.slice(secStart, PromptAuditService._findSectionEnd(prompt, secStart + '【角色感知】'.length, PromptAuditService.SECTION_NAMES_AFTER_ROLE_PERCEPTION));
        // TD-QMZ-PRE2 S-10-count 修正（雷定音 2026-08-10）：原 `section.match(/◆ /g)` 会把
        // 角色记忆段凝练任务回显行「请直接输出…不要 ◆ 角色块」误计为角色块（2026-08-10 4131
        // 实测块数 2/1 假告警，根因：scriptwriter-prompts.log:900 凝练指令含「不要 ◆」）。
        // 改为行首匹配 `^◆ `（多行模式），只统计真正的角色块起始行。
        // TD-P3P3 工序 P3-1（2026-08-10 雷定音）：段落边界复核 + 角色块格式收紧——
        // ScriptwriterAgent 角色块行格式为 `◆ 名字（本命卦：卦）`（ScriptwriterAgent `_buildScriptPrompt` 的 `◆ 名字（本命卦：…）` 角色块行·原 :265），
        // 正则再收紧为 `^◆ .+（本命卦：`：既排除段外冷层记忆（已由 section 截断），
        // 也排除段内指令回显类「◆ 角色块」字样（凝练指令回显四连误报根因，消费暗卫实证）。
        blockCount = (section.match(/^◆ .+（本命卦：/gm) || []).length;
      }
      if (blockCount !== context.presentCount) {
        warnings.push(`S-10-count：角色感知块数 ${blockCount} ≠ 在场角色数 ${context.presentCount}`);
        sentinels.push({ id: 'S-10-count', name: '角色块数', level: 'C', present: true, status: 'warn', conditionMet: true, reason: `块数 ${blockCount}/${context.presentCount}` });
      }
    }

    // 7. 记忆条数观测（SPRINT-39 侦察点补埋 2026-08-13；★TD-20261010-RECALLWIDEN 2026-10-10 加宽阈值）
    // 渲染端已回退为「忠实渲染召回结果，不硬切」；遗忘曲线由召回端窗口 `WINDOW_V0` 承担。
    // ★S-25 阈值 **20 → 80**（★这不是"把体温计改坏"，是负责人 2026-10-09 的裁定本尊）：
    //   逐字「**大胆得拓宽吧，如果顶爆了，那就加宽限制，我们不能为了节省token就弄得角色npc失忆**」
    //   ⇒ ①召回端辰层窗已加宽（`chenDayMax`·窗宽 8 游戏日）⇒ 旧 20 门**必然**被顶爆；
    //     ②「顶爆 ⇒ 加宽限制」⇒ 加宽阈值，**不收窄窗口**（该裁定同时**推翻**了溯源档
    //     `INV-20261010-DECAY-TRACE` §7.3「闸1 阈值不许调松」那条建议：第一目的 = 让角色记得，token 次要）。
    //   阈值依据（只读实算·本档 `mem_1789401115438_3516` 9 个 NPC owner 全量跑真码）：
    //     加宽后 selfBeads 实测上限 = **64**（银蕊）·林婉 **49** ⇒ 80 = 64 + 25% 余量。
    //   ★**加宽 ≠ 取消**（它仍是安全带，保留监视什么）：若某次 scriptwriter Prompt 的 selfBeads 越过 80，
    //     要么辰层窗又被放宽、要么单日珠产量异常膨胀 ⇒ 这一针仍是「她记得太多 / Prompt 长度风险」的
    //     **唯一免费观测**（只 push warning + sentinel `status='warn'`，**不裁剪、不阻断**）。
    if (promptPath === 'scriptwriter') {
      if (context.maxSelfBeadsCount > 80) {
        const reason = `数据门 selfBeads ${context.maxSelfBeadsCount} 条——召回端辰层逐日桶上限已加宽（TD-20261010-RECALLWIDEN：窗宽 8 游戏日 / 逐日 12 辰）；本告警只观测「她记得多不多·Prompt 长度风险」，不裁不切，超限请按『辰层逐日桶上限』(chenDayMax) 核账；若需收口，负责人 2026-10-09 裁定为「加宽限制」而非「收窄窗口」（不能为了节省 token 就让角色 NPC 失忆）`;
        warnings.push(`S-25 她的记忆条数过多：${reason}`);
        sentinels.push({ id: 'S-25', name: '她的记忆条数过多', level: 'O', present: true, status: 'warn', conditionMet: true, reason });
      }
      if (context.maxSceneBeadsSummaryLen > 300) {
        const reason = `数据门 sceneBeads 摘要 ${context.maxSceneBeadsSummaryLen} 字 > 渲染门 substring(0,300) 上限 300，确定性截断`;
        warnings.push(`S-26 此地旧事长度截断：${reason}`);
        sentinels.push({ id: 'S-26', name: '此地旧事长度截断', level: 'O', present: true, status: 'warn', conditionMet: true, reason });
      }
    }

    if (directorFallback) {
      sentinels.push(directorFallback);
      warnings.push(`DIRECTOR-FALLBACK：${directorFallback.reason}`);
    }
    const hasError = sentinels.some(s => s.status === 'error');
    const hasWarn = sentinels.some(s => s.status === 'warn');
    // ★B-5/M2（2026-10-29）· 一轮一条：输入了哪些段 / 在场名单与来源（纯观测，不改行为）
    const inputFacts = sentinels
      .filter((s) => s && s.present === true)
      .map((s) => ({ id: s.id, name: s.name, present: true, length: (typeof s.length === 'number' ? s.length : null) }));
    // ★B-5/M3：present[].source 三值之一（companion_displacement|schedule|unknown）；
    //   取不到来源 ⇒ 显式 unknown（**不许省略字段**）。
    const present = (Array.isArray(context.present) ? context.present : []).map((p) => {
      const src = p && p.source;
      const safe = (src === 'companion_displacement' || src === 'schedule') ? src : 'unknown';
      return { name: String((p && p.name) || '无名'), source: safe };
    });

    return {
      ts: new Date().toISOString(),
      saveId: context.saveId || null,
      gameId: context.gameId || null,
      path: promptPath,
      mode,
      ...directorTrace,
      promptLength: prompt.length,
      sentinels,
      present,
      inputFacts,
      warnings,
      verdict: hasError ? 'fail' : (hasWarn ? 'warn' : 'pass')
    };
  }

  /**
   * 估算段落长度：从锚点到下一个【标题】的字符数
   */
  static _sectionLength(prompt, anchor) {
    if (!anchor) return 0;
    const idx = prompt.indexOf(anchor);
    if (idx === -1) return 0;
    const next = prompt.indexOf('【', idx + anchor.length);
    return (next === -1 ? prompt.length : next) - idx;
  }

  /**
   * 落盘审计报告（JSON Lines，每行一份报告）
   * 与 scriptwriter-prompts.log / subjective-prompts.log 互补：一个看结构体检，一个看完整内容
   */
  static persist(report) {
    try {
      fs.mkdirSync(path.dirname(AUDIT_LOG), { recursive: true });
      fs.appendFileSync(AUDIT_LOG, JSON.stringify(report) + '\n', 'utf8');
    } catch (e) {
      Logger.warn('[PromptAudit] 报告落盘失败（非阻塞）:', e.message);
    }
  }

  /**
   * 全文 Prompt 落盘（独白路径等需要查看完整 Prompt 的链路）
   * 格式对齐 scriptwriter-prompts.log：分隔线 + 时间戳元信息 + 全文
   */
  static logFullPrompt(logFileName, meta, promptText) {
    try {
      const file = require('../utils/logPath').logFilePath(logFileName);   // 支持 DAHUANG_LOG_DIR 干净目录重定向（默认路径不变）
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const metaLines = Object.entries(meta || {}).map(([k, v]) => `${k}: ${v}`).join(' | ');
      const block = `\n${'='.repeat(80)}\n[${new Date().toISOString()}] ${metaLines}\n${'-'.repeat(80)}\n${promptText}\n`;
      fs.appendFileSync(file, block, 'utf8');
    } catch (e) {
      Logger.warn('[PromptAudit] 全文日志写入失败（非阻塞）:', e.message);
    }
  }
}

module.exports = PromptAuditService;
