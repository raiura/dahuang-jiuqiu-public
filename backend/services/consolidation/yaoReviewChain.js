/**
 * C·爻变复核链与角色/层主观视角（YAOENGINE 主场）
 * ─────────────────────────────────────────────────────────────
 * 凝练引擎拆分件（DEEPDIVE-20260827-CENGINESPLIT 案A·批次 S4）
 * 源出：backend/services/consolidationEngine.js 第 1017~1589 行（基线 662c9f79（W1 后体检版·3373 行））
 * 门面：../consolidationEngine.js（单例出口不变，constructor 内 Object.assign 装配）
 * ─── 边界暗卫备注（雷 2026-08-27 施工令：哨点+注释防溯源断链）───
 * · 本文件只导出方法表（含 __meta 溯源），禁止 require 其他 consolidation/* 文件（防循环依赖）
 * · 依赖面仅限：models（同源延迟加载块）+ utils + 引擎既有内联 require
 * · this.* 一律经门面单例解析；跨桶互调（如 _consolidateToMonth→_generateMonthSubjectiveVersions）
 *   由门面装配后天然可用——任何桶内禁止缓存 this 引用到模块作用域
 * · 探针针名冻结（观测口径连续性）；新增逻辑先埋 [引擎-<域>-] 前缀探针再动手
 */
const Logger = require('../../utils/logger');
const modelProvider = require('../modelProvider');
const EmbeddingUtil = require('../../utils/embedding');
const nayiaEngine = require('../nayiaEngine');
const celestialEngine = require('../celestialEngine');
const YaoProfileBuilder = require('../yaoProfileBuilder');
const config = require('../../config');

// B08: 从统一配置读取 embedding 模型，避免硬编码
const EMBEDDING_MODEL = config.embedding.model;

// ═══════════════════════════════════════════════════════════
// 应物六态凝练推进（Agent-O4 v1.0）
// 注：ObjectModel 在 O1 部署后可用；若未部署，consolidateObjectState 会优雅降级
// ═══════════════════════════════════════════════════════════
let ObjectModel = null;
let ChronicleV2 = null;
let chronicleService = null;
try { ObjectModel = require('../../models/object'); } catch (e) { Logger.warn('[ConsolidationEngine] ObjectModel 延迟加载失败（首次部署预期）:', e.message); }
try { ChronicleV2 = require('../../models/chronicle-v2'); } catch (e) { Logger.warn('[ConsolidationEngine] ChronicleV2 延迟加载失败（首次部署预期）:', e.message); }
try { chronicleService = require('../chronicleService'); } catch (e) { Logger.warn('[ConsolidationEngine] chronicleService 延迟加载失败（首次部署预期）:', e.message); }
module.exports = {
  /**
   * 千目凝珠 Phase 1（TD-P1B）：日凝练角色主观视角
   *
   * 为每个有珠子的在场角色并行生成「这个日次对她意味着什么」——
   * 同一个日次，不同的珠子（元册 §4.2）。追加不替换共享摘要。
   *
   * fail-open：单角色失败仅跳过该角色并记 ai-call-errors.log，不阻塞凝练主流程。
   *
   * @param {Array} hourBeads - 日凝练源珠子（辰珠）
   * @param {Object} aiConfig - AI 配置（随日凝练主调用解析）
   * @returns {Object} perCharacter 映射 { [characterId]: { perspective, hexagramShift, dominantEmotion } }
   */
  async _generatePerCharacterPerspectives(hourBeads, aiConfig) {
    const perCharacter = {};
    try {
      const { ChronicleV2, Character } = require('../../models');
      const first = hourBeads[0];

      // 1. 收集有珠子的角色（数据驱动——谁有珠子，谁就有视角）
      const characterIds = [...new Set(
        hourBeads.filter(b => b.ownerType === 'character' && b.ownerId).map(b => String(b.ownerId))
      )];
      if (!characterIds.length) return perCharacter;

      // 2. 角色名解析（失败降级为 ownerId）
      let nameMap = new Map();
      let charMap = new Map();   // E3-PROMPT Step2：char 文档映射（先天爻辞素材）
      try {
        const chars = await Character.find({ _id: { $in: characterIds } }).select('name characterName congenital.hexagram.name congenital.sixYao').lean();
        // E3-PROMPT Step2（2026-08-25）：保留 char 文档供先天爻辞（融合重画素材）提取
        charMap = new Map(chars.map(c => [String(c._id), c]));
        nameMap = new Map(chars.map(c => [String(c._id), c.characterName || c.name]));
      } catch (e) {
        Logger.warn('[Consolidation] 角色名解析失败（降级为 ID）:', e.message);
      }

      // ★TD-INTELSPREAD-T3：镜像珠 `tellCandidate.from` 名字表（**一次查询**·勿 per-character 读·反审 R3 成法）
      let tellFromNames = new Map();
      try {
        const fromIds = [...new Set(
          (hourBeads || [])
            .filter(b => b && b.metadata && b.metadata.tellCandidate && b.metadata.tellCandidate.from)
            .map(b => String(b.metadata.tellCandidate.from))
        )];
        if (fromIds.length) {
          const fromDocs = await Character.find({ _id: { $in: fromIds } }).select('name characterName').lean();
          tellFromNames = new Map(fromDocs.map(c => [String(c._id), c.characterName || c.name]));
        }
      } catch (e) { /* 名字解析降级（用 ID·不阻塞主链） */ }

      // 3. 并行生成（fail-open per 角色）
      // EXP-1（2026-08-15 雷定音 · 日-A 模板）：moodHint（月视角）注入已移除（EXP-001/003），
      // 改为注入 当日 summary（事件骨架）+ 近 5 日已写（防重）+ 玩家身份（EXP-014）。
      // 素材查询走 expPromptSupport（EXP-4 基础设施）。
      let playerIdentity = null;
      let expSupport = null;
      try {
        expSupport = require('../expPromptSupport');
        playerIdentity = await expSupport.resolvePlayerIdentity(first.saveId);
      } catch (e) { /* 玩家身份解析失败不阻塞（模板不注入玩家段） */ }

      // E3-PROMPT Step2：显影整档读一次共享（per saveId——反审 R3：勿 per-character 读）——
      // 上一级显影素材（manifestations 当前——融合重画「先天+上一级+本级」）
      let saveDoc = null;
      try {
        const { UserSave } = require('../../models');
        saveDoc = await UserSave.findById(first.saveId).lean();
      } catch (e) { /* 显影素材查询失败不阻塞 */ }

      await Promise.all(characterIds.map(async (charId) => {
        try {
          const charBeads = hourBeads.filter(b => b.ownerType === 'character' && String(b.ownerId) === charId);
          const charName = nameMap.get(charId) || charId;
          // 本命卦：读 char 文档 congenital.hexagram（对齐月/年路径），勿读首颗珠此刻滑动卦误当本命卦
          const hexagram = charMap.get(charId)?.congenital?.hexagram?.name || '';

          // E3-PROMPT Step2：先天爻辞单行（融合重画素材——八的锚）+ 上一级显影（manifestations 当前——九）
          const charDoc = charMap.get(charId) || {};
          const sixYao = (charDoc.congenital && charDoc.congenital.sixYao) || [];
          const congenitalSixYaoText = sixYao.map(y => '·' + (y.position || '') + '：' + (y.physicalDetail || '')).join('\n');
          const charState = (saveDoc && saveDoc.data && saveDoc.data.characterStates && saveDoc.data.characterStates[charId]) || {};
          const previousManifestation = (charState.houtian && charState.houtian.manifestations) || {};

          // EXP-1 素材：当日 summary + 近 5 日已写（fail-open，查询失败降级空素材）
          let daySummary = '';
          let recentViewpoints = [];
          try {
            const day = first.spacetime?.day;
            if (expSupport && day != null && first.spacetime?.year != null && first.spacetime?.month != null) {
              daySummary = await expSupport.queryDaySummary({
                gameId: first.gameId, saveId: first.saveId, charId,
                year: first.spacetime.year, month: first.spacetime.month, day
              });
            }
          } catch (e) { /* 当日 summary 查询失败不阻塞 */ }
          try {
            if (expSupport) {
              recentViewpoints = await expSupport.queryRecentDayViewpoints({
                gameId: first.gameId, saveId: first.saveId, charId,
                beforeDay: first.spacetime?.day ?? 999, n: 5
              });
            }
          } catch (e) { /* 防重素材查询失败不阻塞 */ }

          // ★★TD-20261228-EMERGENCE-DIRECTOR（Q3 甲 / Q4 甲）：契约 V2 下按当日真实接触分流玩家段、
          //   注入程序算出的接触间隔硬事实、并换用严格同月近日窗；V1 路径逐字不动（A 组对照开关）。
          const _emgV2 = require('../emergenceContract').isEmergenceV2();
          let effPlayerIdentity = playerIdentity;
          let contactFact = null;
          let hasPlayerDay = true;
          if (_emgV2 && expSupport) {
            try {
              const contactCtx = await expSupport.computeDayPlayerContact({
                gameId: first.gameId, saveId: first.saveId, charId,
                year: first.spacetime?.year, month: first.spacetime?.month, day: first.spacetime?.day,
                hourBeads: hourBeads || [],
                playerCharId: saveDoc?.data?.userCharacter?.characterId || ''
              });
              hasPlayerDay = !!contactCtx.hasPlayerDay;
              contactFact = contactCtx.contactFact || null;
              effPlayerIdentity = hasPlayerDay
                ? { name: contactCtx.evidencePlayerName || playerIdentity?.name || '玩家', gender: playerIdentity?.gender || '', hexagram: playerIdentity?.hexagram || '' }
                : null;
              if (first.spacetime?.year != null && first.spacetime?.month != null && first.spacetime?.day != null) {
                recentViewpoints = await expSupport.queryRecentDayViewpointsV2({
                  gameId: first.gameId, saveId: first.saveId, charId,
                  year: first.spacetime.year, month: first.spacetime.month, beforeDay: first.spacetime.day, n: 5
                });
              }
            } catch (e) {
              Logger.warn('[Consolidation] V2 接触事实取数降级（按纯日程视角处理）:', e.message);
              hasPlayerDay = false; effPlayerIdentity = null;
            }
          }

          const perspective = await this._generateCharacterPerspective({
            charId, charName, hexagram, charBeads, aiConfig,
            daySummary, recentViewpoints, playerIdentity: effPlayerIdentity,
            previousManifestation, congenitalSixYaoText,
            tellFromNames,   // ★TD-INTELSPREAD-T3：镜像珠 from 名字表（一次查询注入）
            contactFact, hasPlayerDay, emergenceV2: _emgV2
          });
          if (perspective) {
            perCharacter[charId] = { perspective, hexagramShift: '', dominantEmotion: '' };
          }
        } catch (charErr) {
          Logger.warn(`[Consolidation] 角色视角生成失败（跳过 ${charId}）:`, charErr.message);
          require('../../utils/aiCallErrorLog').logAiCallError({
            source: 'ConsolidationEngine.perCharacter',
            character: charId,
            saveId: first.saveId, gameId: first.gameId,
            error: charErr
          });
        }
      }));

      Logger.info(`[Consolidation] 角色视角生成完成: ${Object.keys(perCharacter).length}/${characterIds.length} 角色`);
    } catch (err) {
      Logger.warn('[Consolidation] 角色视角生成整体失败（降级为无视角）:', err.message);
    }
    return perCharacter;
  },
  /**
   * Y-E3 通用累积复核应用（2026-08-25 雷定音：日月年乃至元会运世留好接口）——
   * 日/月/年凝练的 dayYaoReview/monthYaoReview/yearYaoReview 共用此函数：
   *   解析确认 → 命盘共振加成（E3-3）→ applyDayReview（显影覆盖+drift+历史链双轨）→ 针+context-trace。
   * @param {Object} opts - { charId, charName, hexagram, review, level }
   *   level: 'day'|'month'|'year'|'era'|'cycle'|'epoch'|'origin'——后四级（元会运世）接口预留：
   *   接入时调用方传对应层级的 review（time-hierarchy LAYER_ORDER 驱动），本函数逻辑层级无关。
   */
  /**
   * E3-PROMPT Step5（2026-08-25）：截断 JSON 融合抢救（对齐辰凝 _salvageTruncatedJson 抗转义）——
   * 提取 perspective（纯文本）+ review 标量（touched/yaoPosition/drift 等——静默丢失修复）；
   * 抢救无果 → null（调用方弃写，防 JSON 壳污染）。
   */
  _salvagePerspectiveJson(raw, reviewKey) {
    if (!raw || raw[0] !== '{') return null;
    const grabStr = (key) => {
      const mt = raw.match(new RegExp('"' + key + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"'));
      return mt ? mt[1].replace(/\\n/g, '\n').replace(/\\"/g, '"') : null;
    };
    const grabNum = (key) => {
      const mt = raw.match(new RegExp('"' + key + '"\\s*:\\s*(-?[0-9.]+)'));
      return mt ? Number(mt[1]) : null;
    };
    const grabBool = (key) => {
      const mt = raw.match(new RegExp('"' + key + '"\\s*:\\s*(true|false)'));
      return mt ? mt[1] === 'true' : null;
    };
    const perspective = grabStr('perspective');
    if (!perspective || !perspective.trim()) return null;
    const review = {};
    if (reviewKey) {
      const t = grabBool('touched');
      const pos = grabNum('yaoPosition');
      if (t === true && Number.isInteger(pos)) {
        review.touched = true;
        review.yaoPosition = pos;
        review.driftDirection = grabStr('driftDirection') || undefined;
        review.driftAmount = grabNum('driftAmount');
        review.manifestationText = grabStr('manifestationText') || '';
        review.rationale = grabStr('rationale') || '';
      }
    }
    // ★TD-INTELSPREAD-T3：toldHint 同抢救（截断 JSON 下尽量保"她听到了什么"）——
    //   worth 抓不到 ⇒ null（保持未结算·宁缺勿滥）；抓得到 ⇒ 按三态契约交结算侧。
    let toldHint = null;
    const worth = grabBool('worth');
    if (worth !== null) {
      toldHint = { worth, from: grabStr('from') || null, what: grabStr('what') || '', stance: grabStr('stance') || '' };
    }
    return { perspective: perspective.trim(), review, toldHint };
  },
  /**
   * 实测修复（2026-08-27）：AI 复核产物的 yaoPosition 可能是中文序数（初九/九二/上六…）
   * 或数字字符串——原严格 Number.isInteger 闸把合法 touched 月复核静默丢弃
   * （TEST-GUIDE §七 专测实锤：林婉 level=month touched=true yao=初九 被弃，monthLock 永不落）。
   * 归一化到 0..5；不可判读返回 null。注意：必须是实例方法——生产路径全部以 this._normYaoPosition
   * 调用（静态版曾致 perCharacter 全灭「is not a function」，ai-call-errors 实录）。
   */
  _normYaoPosition(v) {
    if (Number.isInteger(v) && v >= 0 && v <= 5) return v;
    if (typeof v === 'string') {
      const t = v.trim();
      if (/^初/.test(t)) return 0;            // 初九/初六
      if (/^上/.test(t)) return 5;            // 上九/上六
      // 中间四爻：位置字在第二位（九二/六三/九四/六五…）——首字符是九(阳)/六(阴)
      const m = t.match(/^[九六][二三四五]$/);
      if (m) return { '二': 1, '三': 2, '四': 3, '五': 4 }[t[1]];
      const n = parseInt(t, 10);
      if (Number.isInteger(n) && n >= 0 && n <= 5) return n;
    }
    return null;
  },
  async _applyConsolidationReview({ charId, saveId = '', charName, hexagram, review, level = 'day', monthKey = '', gameTime = null }) {
    if (!review || review.touched !== true || !Number.isInteger(review.yaoPosition)) return;
    try {
      let driftAmount = review.driftAmount || 0;
      let resonanceNote = '';
      try {
        const { detectResonance } = require('../mingpanResonance');
        const { Character } = require('../../models');
        const char = await Character.findById(charId).select('mingPan').lean();
        const res = detectResonance({ hexagram: hexagram || undefined, mingPan: char?.mingPan || null, mode: (char?.mingPan?.resonanceMode) || 'rule' });
        if (res.hit) {
          driftAmount = Math.min(driftAmount + res.bonus, 1);
          resonanceNote = `（命盘共振：${res.relation} +${res.bonus}）`;
          try {
            const { trace } = require('../../utils/contextTrace');
            trace(`命盘共振 命中=${charName} ${res.reason} 加成+${res.bonus} (${level}复核)`);
          } catch (_) { /* 追踪静默 */ }
        }
      } catch (resErr) { Logger.warn('[Consolidation] 命盘共振检测失败（不加成）:', resErr.message); }
      // saveStateService 为单例实例导出（module.exports = new SaveStateService()）——
      // 不能解构（{ SaveStateService } 得 undefined），整模块导入直接当实例用（对齐全项目惯例）。
      const SaveStateService = require('../saveStateService');
      const applyResult = await SaveStateService.applyDayReview(saveId, charId, {
        yao: review.yaoPosition,
        manifestationText: review.manifestationText || '',
        driftAmount,
        driftDirection: review.driftDirection || undefined,
        rationale: (review.rationale || '') + resonanceNote,
        characterName: charName,
        congenitalHexagram: hexagram || undefined
      }, {
        level, monthKey,
        // ★MAINLINE-A 第5步：把「游戏内日序号」交给 `applyDayReview`（日轴入账 + 势按日衰减）
        //   —— 取不到（无 spacetime）⇒ `null` ⇒ 该条 drift **不写 atDay**（读侧计入 undated·不衰减）。
        nowDay: require('../houtianStateEngine').gameDayOf(gameTime),
        // ★★T1-2（2026-09-24）：把**原始游戏时刻**也交给它 —— 「当前本卦」的**到时回归扫描**
        //   （日复核 = 一天一次的决断点）需要它来判 `regression.maxGameDay` / `untilChenKey`。
        //   ★本处**手里本来就有** `gameTime`（上面那行就在用它算日序号）⇒ 不新增读档、不新增入参来源。
        gameTime
      });   // E3-PROMPT Step3：月锁定（R5——月内日复核不覆盖显影）
      const { probe } = require('../../utils/probeLogger');
      probe('爻变-' + level + '复核', '角色=' + charName + '(' + charId + ') 爻位=' + review.yaoPosition + ' 量=' + driftAmount + resonanceNote + ' 显影=' + (review.manifestationText || '').length + '字');
      probe('爻变-' + level + '写入', '角色=' + charName + '(' + charId + ') applied=' + (applyResult && applyResult.applied) + ' manifest=' + (applyResult && applyResult.manifestWritten) + ' drift=' + (applyResult && applyResult.driftApplied) + ' crossed=' + ((applyResult && applyResult.crossed) || false));
    } catch (applyErr) {
      Logger.warn('[Consolidation] ' + level + '复核写入失败（非阻塞）:', applyErr.message);
    }
  },
  /**
   * 单角色视角 Prompt（TD-P1B，2026-07-31 雷定音修订版）
   * 注入她的珠子材料（完整不截断）+ 卦象 + 最近内心——视角的真实来源。
   * maxTokens 5000（雷：500 仍太少，避免截断）；timeout 180s（对齐独白链路）。
   */
  /**
   * 单角色日视角 Prompt（EXP-1，2026-08-15 雷定音 · 日-A 定稿模板接入）
   *
   * 日-A 定稿四要素（DESIGN-20260815-EXP-PROMPTS §一）：
   *   1. 【今日之事】当日 summary 事件骨架（EXP-010：viewpoint 锚定 summary 事件）
   *   2. 【今日的辰珠】她参与的事件细节（对话原句可回溯）
   *   3. 【近日已写】近 5 日已写 viewpoint——新日不得重复主题与意象（EXP-009/012）
   *   4. 【玩家身份】段（EXP-014：涉及荒逆用名，不用他/她）
   * 移除：moodHint（月视角）注入——EXP-001/003（月参考锚定是日视角同质化根源）
   *
   * @param {Object} opts - { charName, hexagram, charBeads, aiConfig, daySummary, recentViewpoints, playerIdentity }
   *   - daySummary: 当日日珠 summary（事件骨架；由调用方查 layer=2 日珠兜底）
   *   - recentViewpoints: [{day, viewpoint}] 近 5 日已写（防重素材）
   *   - playerIdentity: {name, gender, hexagram} | null（null 不注入玩家段）
   */
  async _generateCharacterPerspective({ charId, charName, hexagram, charBeads, aiConfig, daySummary = '', recentViewpoints = [], playerIdentity = null, previousManifestation = {}, congenitalSixYaoText = '', tellFromNames = null, contactFact = null, hasPlayerDay = true, emergenceV2 = null }) {
    // ★TD-INTELSPREAD-T3：【今日所闻候选】素材段（未结算镜像珠）——
    //   ★零回归：无镜像珠 ⇒ 空串 ⇒ prompt 与旧形逐字一致（锚钉）；
    //   ★输出契约同步加 toldHint（同日YaoReview 同族扩展·E3-1 先例·不新增 AI 调用）。
    const tellBlock = this._buildTellCandidateBlock({ charBeads, tellFromNames });
    const toldContract = tellBlock
      ? ',"toldHint":{"worth":true,"from":"<候选 entryId 或 null>","what":"≤80字·她记住的一句","stance":"信|半信|疑"}'
      : '';
    const _emgV2 = require('../emergenceContract').isEmergenceV2(emergenceV2);

    let playerBlock, recentBlock, contactBlock = '', recentTitle, beadLineList, reqHeadLines;
    if (!_emgV2) {
      // V1（A 组对照）——与原模板逐字一致
      playerBlock = playerIdentity?.name
        ? `【玩家身份】${playerIdentity.name}（${playerIdentity.gender || '未知'}，本命卦：${playerIdentity.hexagram || '未知'}）——与她对话的那个人。涉及他时用名字「${playerIdentity.name}」指代（首现必用名），不用「他/她」模糊指代。素材中「玩家」即 ${playerIdentity.name}。`
        : '';
      recentBlock = recentViewpoints.length
        ? recentViewpoints.map(v => `- 第${v.day ?? '?'}日：${v.viewpoint}`).join('\n')
        : '-（无近日记录）';
      recentTitle = '【近日已写】（近 5 日她的日视角——新日不得重复其主题与意象）';
      beadLineList = charBeads.map(b => `- [${b.yaoProfile?.hexagram || ''}] ${b.summary || ''}`);
      reqHeadLines = [
        '请写一段「她眼中的今天」（80~150 字）：',
        '- 第一人称，她的在意与归因',
        '- 必须锚定至少一个今日真实事件（引用对话原句或场景细节，如「他说\'一般\'」）',
        '- 意象保持她的本色，但不得与【近日已写】重复',
        '- 不是感悟总结，是"今天发生的某件事，在我心里留下了什么"'
      ];
    } else {
      // ★V2（B 组）：① 涉玩家日给带同一性/素材优先称呼纪律的玩家段 + 程序接触间隔硬事实；无玩家日不注入玩家段。
      //   ② 对话珠补 ≤180 字原文片段供真引用；③ 近日已写降为旧文风参考；④ 无玩家日禁写「某人没来/凭空来访」。
      // ★M5（2027-01-01 主干治理总纲）：废「素材原句称呼优先」，以存档正名为唯一正名；素材中「玩家/殿下/旧名」凡指玩家者归一。
      //   保留【玩家身份】${name} 前缀与「引号内台词逐字不改」边界，兼容 ED-5 与「引用原话逐字一致」契约；去「涉及他」性别硬编码。
      playerBlock = hasPlayerDay && playerIdentity?.name
        ? `【玩家身份】${playerIdentity.name}（与她对话的玩家。正名唯一为「${playerIdentity.name}」：素材里出现的「玩家」标签、称呼如「殿下」或历史旧名，凡指玩家本人者一律视为「${playerIdentity.name}」，正文叙述指代玩家时只用名字「${playerIdentity.name}」，不用「他/她/玩家/殿下」混指，也不沿用素材另起名字把一人说成两人。引用带说话人标签的片段时，说话人标签写「${playerIdentity.name}」，引号内台词原句保持逐字不改；今日之事与玩家是否出场仍以【今日的辰珠】和【接触事实】为准，不虚构。）`
        : '';
      if (hasPlayerDay) {
        const cf = contactFact || { daysSince: null };
        const cfText = cf.daysSince != null
          ? `你上一次与玩家有真实接触（对话/传音/同场）是在 ${cf.lastDateLabel}（距今天已隔 ${cf.daysSince} 个游戏日）${cf.lastSummary ? `，上次片段：「${cf.lastSummary}」` : ''}。涉及相隔时间时只以此事实与当日素材为准，不得虚构相隔天数。`
          : '此前无与玩家的历史接触记录可考（请勿编造过往漫长的等待天数）。';
        contactBlock = `【接触事实·程序计算】${cfText}`;
      }
      recentTitle = '【近日已写】（旧日文风参考——仅供避免重复措辞，非今日事实来源；事实只认【今日的辰珠】与【接触事实】）';
      recentBlock = recentViewpoints.length
        ? recentViewpoints.map(v => `- ${v.dateLabel ? `[${v.dateLabel}]` : `第${v.day ?? '?'}日`}：${v.viewpoint}`).join('\n')
        : '-（无近日记录）';
      beadLineList = charBeads.map(b => {
        const base = `- [${b.yaoProfile?.hexagram || ''}] ${b.summary || ''}`;
        const fleshOne = String(b.flesh || '').replace(/\s+/g, ' ').trim();
        return (fleshOne && (b.eventType === 'dialogue' || b.beadType === 'message'))
          ? `${base}｜原文片段：${fleshOne.slice(0, 180)}`
          : base;
      });
      reqHeadLines = hasPlayerDay
        ? [
          '请写一段「她眼中的今天」（80~150 字）：',
          '- 第一人称，她的在意与归因',
          '- 只锚定【今日的辰珠】里真实发生的细节（引用原话须与「原文片段」逐字一致，无原文片段时只写场景动作细节，不虚构玩家对话原句）',
          '- 涉及玩家的时间间隔必须与【接触事实】一致；意象保持她的本色，但不得与【近日已写】重复措辞',
          '- 不是感悟总结，是"今天发生的某件事，在我心里留下了什么"'
        ]
        : [
          '请写一段「她眼中的今天」（80~150 字）：',
          '- 第一人称，写今日真实经历在她心里的印子与归因——今日无与玩家的接触事实，写她自己对当日场景、事务与身体状态的感受，**不要写玩家、不要写“某人没来/等人”或虚构未出场者来访**',
          '- 只锚定【今日的辰珠】里真实发生的场景与动作细节（引用原话须与「原文片段」逐字一致，不虚构对话）',
          '- 意象保持她的本色；下方【近日已写】仅供避免重复措辞，严禁把其中的人名、等待或事件搬进今天',
          '- 不是感悟总结，是"今天发生的某件事，在我心里留下了什么"'
        ];
    }

    // ★探针（V2 契约）：视角分流与喂入事实留痕（干净 log 核查锚）
    if (_emgV2) {
      try {
        const _st = (charBeads[0] && charBeads[0].spacetime) || {};
        require('../../utils/probeLogger').probe('凝练-视角分流',
          `角色=${charName} 日=${_st.month || '-'}/${_st.day || '-'} 涉玩家=${hasPlayerDay ? '是' : '否'} 模板=${hasPlayerDay ? '玩家关系版' : '日常自我版'} 间隔日=${contactFact?.daysSince != null ? contactFact.daysSince : '-'} 玩家指代=${hasPlayerDay ? (playerIdentity?.name || '-') : '-'} 近日参考=${recentViewpoints.length}`);
      } catch (_) { /* 埋点静默 */ }
    }

    const system = `你是${charName}（本命卦：${hexagram || '未知'}）。以她的第一人称回望今天。`;

    const user = [
      playerBlock,
      '',
      '【今日之事】（客观编年，事件骨架）',
      daySummary || '（当日无 summary——以【今日的辰珠】为准）',
      '',
      '【今日的辰珠】（她参与的事件细节）',
      ...beadLineList,
      '',
      // ★TD-INTELSPREAD-T3：候选段仅在存在未结算镜像珠时出现（无 ⇒ 零字符·零回归）
      ...(tellBlock ? [tellBlock, ''] : []),
      ...(contactBlock ? [contactBlock, ''] : []),
      recentTitle,
      recentBlock,
      '',
      // E3-PROMPT Step2（2026-08-25 雷定音）：融合重画素材——先天爻辞（八·锚）+ 上一级显影（九·当前态），
      // 只重写被触动爻（不是自由发挥）；素材不得写入 JSON 输出
      '【上一级显影·融合重画素材】（素材仅供凝练，不得写入 JSON 输出）',
      (congenitalSixYaoText ? '先天爻辞（锚）：\n' + congenitalSixYaoText : '先天爻辞：（无）'),
      (Object.keys(previousManifestation).length
        ? '当前显影（上一级）：' + Object.entries(previousManifestation).map(([k, v]) => '第' + (Number(k) + 1) + '爻：' + String(v).slice(0, 120)).join(' ｜ ')
        : '当前显影：（无——首次）'),
      '——若判定触动某爻：以「先天爻辞（锚）+ 上一级显影（上一态）+ 今日经历」融合重写该爻显影（写出变化演进）',
      '',
      ...reqHeadLines,
      '',
      // Y-E3 观法二（2026-08-25 雷定音 E3-1：日凝练同调用扩展——累积复核）：
      // 辰级=即时观（封珠即判）；日级=复盘观——AI 看全天经历链判断跨珠累积触动（单珠判定 miss 的大势）。
      // jsonMode 双产物：perspective + dayYaoReview（E3-4 独立二次判定——日级看到辰级看不到的势）。
      '【当日累积爻变复核】（观法二·复盘观——辰级即时判定之外，看今日全链的累积之势）',
      '请判断：今日的经历链（【今日的辰珠】+【今日之事】）是否存在**跨珠累积的爻变触动**——',
      '如：多次同向经历的叠加、一次大事件的余波、今日整体的心境位移——这些都是单珠辰级判定可能漏掉的「势」。',
      '若今日确实累积触动了某一爻，给出 dayYaoReview（爻位 0-5 / 方向 yang|yin / 量 0-1 / 该爻后天显影文本 manifestationText——',
      // ★2026-09-22（`会典 85` 实例 #17/#18 同族收敛）：方向**参照系**必须与引擎/辰凝 prompt **同一口径** ——
      //   旧文只写"方向 yang|yin"不写参照 ⇒ 模型可能自行套"先天口诀"（已废）。见 `modelProvider.js` 辰凝 prompt 同句。
      '★方向由你按她的心境判（yang=向更开/更阳的一侧，yin=向更闭/更阴的一侧）——不查先天、不套口诀；已翻过一侧的爻，回动同样合法（结构层只记账不改判）。',
      '以她的第一人称写这段经历在这根爻上留下的显影，1200 字内（融合先天爻辞与上一级显影的演进——不是自由发挥）；无明显累积触动则 dayYaoReview.touched=false。',
      '',
      '严格按 JSON 输出（不要 markdown、不要额外说明）：',
      '{"perspective":"她眼中的今天…","dayYaoReview":{"touched":true,"yaoPosition":0,"driftDirection":"yang","driftAmount":0.1,"manifestationText":"…显影…","rationale":"…"}' + toldContract + '}',
      '',
      '范例：',
      '她今日的珠子：他问"苍雪，你在这里做什么呢"——我原以为是寻常一句，却让杯沿的霜褪了白。',
      '她眼中的今天：那句"你在这里做什么"落下来时，我正看着杯沿的霜褪尽最后一分白。声音不是从门外来的，是从心底某个许久没人踏足的井底漾上来的——我答不上来，只把茶盏往灯影里推了半寸。'
    ].join('\n');

    // 侦察补强（2026-07-31）：角色视角 Prompt 全文落盘（调用前落盘——调用挂起/失败也有现场）
    try {
      require('../promptAuditService').logFullPrompt('condensation-prompts.log', {
        type: 'perspective', character: charName, beads: charBeads.length
      }, system + '\n' + user);
    } catch (e) { /* 静默 */ }

    const text = await modelProvider.condense({ system, user }, {
      aiConfig,
      temperature: 0.7,
      maxTokens: 5000,
      timeout: 180000,
      jsonMode: true   // Y-E3：双产物（perspective + dayYaoReview 累积复核）
    });
    // Y-E3 观法二（2026-08-25 雷定音）：解析 jsonMode 双产物——perspective 返回文本；dayYaoReview 触发 applyDayReview（显影+drift）
    const raw = (typeof text === 'string' ? text : '').trim();
    // ★★T1-2 补修（2026-09-24 · P3 反核拦路②）：**到期扫描必须与"AI 说有变"解耦**。
    //   ── 病：`applyDayReview` **只在 `touched===true` 时被调**（下面那两个分支）⇒
    //      一条到期本卦若该角色连续几日 `touched=false`，就**一次探针都不打、一次撤层都不做**
    //      ⇒ "日复核＝一天一次的决断点"（施工令 §三）在那几天**名存实亡**。
    //   ── 修：在**没有"变"的那条路**上也扫一次（有"变"时由 `applyDayReview` 扫·**不重复扫**）。
    //      ★判据/写口都仍是那一份（本处只多一个**触发点**，不是第二处实现）。
    //      ★钟用**存档时刻**（`currentHexagramRegressor` 内部优先取 `worldState.gameTime`）——
    //        此处**不传** `gameTime`，免得又拿"珠子 spacetime"当钟（反核挂账③）。
    const _scanExpiredHex = async () => {
      try {
        const Regressor = require('../currentHexagramRegressor');
        await Regressor.scanAndRegress({
          saveId: charBeads[0]?.saveId || '', characterId: charId, reason: '到时回归（日复核·无变路）'
        });
      } catch (e) {
        Logger.warn('[Consolidation] 本卦到期扫描失败（非阻塞·无变路）:', e.message);
      }
    };
    try {
      const parsed = JSON.parse(raw);
      // ★TD-INTELSPREAD-T3：toldHint 抽取与结算（worth=true 才落珠·机器校验在 tellSettleService·非阻塞）
      await this._settleToldHintFromReview({ hint: parsed?.toldHint, charId, charName, charBeads });
      const _dyn = this._normYaoPosition(parsed?.dayYaoReview?.yaoPosition);
      const _touched = parsed?.dayYaoReview?.touched === true && _dyn !== null;
      if (_touched) {
        parsed.dayYaoReview.yaoPosition = _dyn;   // 实测修复：中文序数→整数爻位
        // Y-E3（2026-08-25）：统一走通用复核应用（命盘共振+显影+drift+针+追踪——day 级）
        const _sp = charBeads[0]?.spacetime;
        await this._applyConsolidationReview({ saveId: charBeads[0]?.saveId || '', charId, charName, hexagram, review: parsed.dayYaoReview, level: 'day', monthKey: (_sp && _sp.year != null && _sp.month != null) ? (_sp.year + '-' + _sp.month) : '', gameTime: _sp });
      } else {
        // ★无变之日：仍要扫"她有没有该回来的本卦"（见上方注）
        await _scanExpiredHex();
      }
      return String(parsed?.perspective || '').trim();
    } catch (e) {
      // 非 JSON（AI 未按契约）：以 { 开头（疑似截断 JSON）→ 融合抢救（提取 perspective + dayYaoReview 标量——
      // E3-PROMPT Step5 2026-08-25 扩展：静默丢失修复 + 抗转义）；纯文本 → 整段当 perspective（旧行为降级）
      if (raw.startsWith('{')) {
        const salvaged = this._salvagePerspectiveJson(raw, 'dayYaoReview');
        if (salvaged) {
          // ★TD-INTELSPREAD-T3：抢救路同样结算 toldHint（非阻塞）
          await this._settleToldHintFromReview({ hint: salvaged.toldHint, charId, charName, charBeads });
          const _dsyn = this._normYaoPosition(salvaged.review && salvaged.review.yaoPosition);
          if (salvaged.review && salvaged.review.touched === true && _dsyn !== null) {
            salvaged.review.yaoPosition = _dsyn;   // 实测修复：抢救路径同样归一化
            await this._applyConsolidationReview({ saveId: charBeads[0]?.saveId || '', charId, charName, hexagram, review: salvaged.review, level: 'day', gameTime: charBeads[0]?.spacetime });
            try {
              const { probe } = require('../../utils/probeLogger');
              probe('爻变-抢救', '角色=' + charName + '(' + charId + ') day复核截断抢救→提取爻位=' + salvaged.review.yaoPosition);
            } catch (_) { /* 埋点静默 */ }
          }
          return salvaged.perspective;
        }
        return '';
      }
      return raw;
    }
  },
  /**
   * ★TD-INTELSPREAD-T3 ·【今日所闻候选】素材段（纯函数·免 mock 可测）
   *   素材 = charBeads 中**未结算镜像珠**（`metadata.tellCandidate` 存在且 `tellResult.settled≠true`）；
   *   ★零回归：无镜像珠 ⇒ `''`（调用方据此不插段·prompt 逐字旧形）；
   *   ★候选只能从这里出（封闭集·防幻觉）：`offeredFrom` 全集由结算侧从同一数据源重建。
   * @param {Object} p - { charBeads, tellFromNames?: Map }
   * @returns {String}
   */
  _buildTellCandidateBlock({ charBeads, tellFromNames = null } = {}) {
    const mirrors = (charBeads || []).filter(b =>
      b && b.metadata && b.metadata.tellCandidate
      && !(b.metadata.tellResult && b.metadata.tellResult.settled));
    if (!mirrors.length) return '';
    const nameOf = (id) => (tellFromNames && tellFromNames.get(String(id))) || String(id);
    const lines = [];
    for (const m of mirrors) {
      const tc = m.metadata.tellCandidate;
      const cands = (tc.candidates || [])
        .map((c, i) => `  ${i + 1}) [${c.entryId}] ${c.summary}`)
        .join('\n');
      lines.push(`- 与${nameOf(tc.from)}共位时，她可能对你提起：\n${cands || '  （无候选）'}`);
    }
    return '【今日所闻候选】（今日与你共位的这些人，可能告诉了你什么——判定规则：\n'
      + '- toldHint.from 只能填下列候选 entryId（或 null）；没有值得记的 ⇒ "worth":false；\n'
      + '- what=你记住的一句（≤80字·你的视角）——★必须是所选候选内容的**转述**：贴着该候选的原意，'
      + '**不得引入候选之外的事实/人名/场景**（D-1·雷 2026-11-23 定音：源必须载言·不许借题发挥）；\n'
      + '- stance=你信不信（信|半信|疑））\n'
      + lines.join('\n');
  },
  /**
   * ★TD-INTELSPREAD-T3 · toldHint 结算（日复盘观挂点·机器校验经 tellSettleService·非阻塞）
   *   ★三态契约（歧义不回写）：
   *   · hint 缺失 ⇒ **保持未结算**（宁缺勿滥·明日复盘观再判）；
   *   · worth===false ⇒ 全部未结算镜像回写 `not_worth`（终态留痕·不再复判）；
   *   · worth===true ⇒ 只结算**被选中候选所在镜像珠**（其余镜像保持未结算——她们还可能传别的）。
   */
  async _settleToldHintFromReview({ hint, charId, charName, charBeads }) {
    try {
      const mirrors = (charBeads || []).filter(b =>
        b && b.metadata && b.metadata.tellCandidate
        && !(b.metadata.tellResult && b.metadata.tellResult.settled));
      if (!mirrors.length) {
        if (hint && hint.worth === true) {
          try { require('../../utils/probeLogger').probe('告知-语义', `挂点=日复盘观 角色=${charName} toldHint=有但无未结算镜像（不落）`); } catch (_) { /* 静默 */ }
        }
        return;
      }
      const tellSettle = require('../tellSettleService');
      // hint 缺失/解析失败 ⇒ 保持未结算（明日再判·不回写）
      if (!hint) return;
      if (hint.worth !== true) {
        for (const m of mirrors) {
          await tellSettle.settleMirrorReject({ gameId: m.gameId, saveId: m.saveId, mirrorEntryId: m.entryId, reason: 'not_worth' });
        }
        try { require('../../utils/probeLogger').probe('告知-语义', `挂点=日复盘观 角色=${charName} toldHint=无 镜像终态=${mirrors.length}`); } catch (_) { /* 静默 */ }
        return;
      }
      if (!hint.what || !String(hint.what).trim()) return;
      const offeredFrom = [];
      const mirrorByCandidate = new Map();
      for (const m of mirrors) {
        for (const c of (m.metadata.tellCandidate.candidates || [])) {
          offeredFrom.push(String(c.entryId));
          mirrorByCandidate.set(String(c.entryId), m);
        }
      }
      const from = String(hint.from || '');
      const mirror = mirrorByCandidate.get(from);
      try { require('../../utils/probeLogger').probe('告知-语义', `挂点=日复盘观 角色=${charName} toldHint=有 from=${from || 'null'}`); } catch (_) { /* 静默 */ }
      if (!mirror) return;   // 不在候选集（拒·双保险：settleTold 的 offeredFrom 亦拦）
      await tellSettle.settleTold({
        gameId: mirror.gameId, saveId: mirror.saveId, ownerId: charId,
        spacetime: mirror.spacetime, sceneId: (mirror.spacetime && mirror.spacetime.sceneId) || '',
        toldBy: String(mirror.metadata.tellCandidate.from), toldByKind: 'character',
        toldFrom: from, toldVia: String(mirror.entryId), what: hint.what,
        ...(hint && hint.stance ? { stance: hint.stance } : {}),
        mirrorEntryId: String(mirror.entryId), offeredFrom
      });
    } catch (e) {
      Logger.warn('[Consolidation] toldHint 结算失败（非阻塞）:', e.message);
    }
  },
  /**
   * 防御性读取 subjectiveVersions 条目（TD-P40P0）
   * 月/年凝练源珠子可能为 mongoose document（subjectiveVersions 为 Map）或
   * lean/plain object——统一归一为 [charId, version] 条目数组，两种入参均安全。
   */
  _subjectiveVersionEntries(bead) {
    const sv = bead?.subjectiveVersions;
    if (!sv) return [];
    if (sv instanceof Map) return Array.from(sv.entries());
    if (typeof sv === 'object') return Object.entries(sv);
    return [];
  },
  /**
   * 千目凝珠 Phase 4（TD-P40P0/P1，2026-08-13 雷定音）：月/年珠逐角色分布式凝练（通用层）
   *
   * 素材链：她的上一层视角（subjectiveVersions[charId].viewpoint）→ 她的本层视角。
   *   月：她的日视角 → 她的月视角；年：她的月视角 → 她的年视角（四层逐层升维）。
   * 参与者集 = 所有源珠 subjectiveVersions 的 key 并集（key 集=参与者集，现成机制）。
   * 素材过滤（memoryFilter V0，雷定音②）：只凝她参与的源珠——未参与的不进她的素材。
   * legacy 兜底：存量源珠无 subjectiveVersions → 该角色天然缺席（key 集为空即跳过），
   *   读侧 fallback 共享 summary（P2 召回端 / Phase 3 legacy 同模式）。
   *
   * 拓展点（P0-3 备注）：
   *   1. 时间层级：本模式可延伸至 元/会/运/世（雷 08-13 提示更少频率），
   *      level 参数扩展，凝练频率随层级递增而递减。
   *   2. 素材过滤粒度：当前=参与者集（零成本实现）；后续如需「在场但未参与」
   *      「仅重要事件参与」等细粒度，在下方 herBeads filter 处扩展。
   *
   * fail-open：单角色失败仅跳过并记 ai-call-errors.log，不阻塞主凝练与其他角色。
   *
   * @param {Array} sourceBeads - 本层凝练源珠子（月=日珠，年=月珠）
   * @param {String} objectiveSummary - 共享本层珠客观编年（世界的容器，作视角对照锚）
   * @param {Object} aiConfig - AI 配置（随本层凝练主调用解析）
   * @param {Object} layerOpts - { label('月'/'年'), perspectiveType, errorSource,
   *   unitLabel(bead)=>'第X日'/'第X月', buildPrompt({charName, objectiveSummary, viewpoints, playerIdentity}) }
   * @returns {Object} { [charId]: { viewpoint, emotion, memoryTriggered, hexagramShift, moodDelta } }
   */
  async _generateLayerSubjectiveVersions(sourceBeads, objectiveSummary, aiConfig, layerOpts) {
    const versions = {};
    const { label, perspectiveType, errorSource, unitLabel, buildPrompt } = layerOpts;
    try {
      const { Character } = require('../../models');
      const first = sourceBeads[0];

      // EXP-2/3（2026-08-15 雷定音 · 月-A/年-A）：玩家身份注入（EXP-014）——
      // resolvePlayerIdentity 失败降级 null（模板不注入玩家段）
      let playerIdentity = null;
      try {
        playerIdentity = await require('../expPromptSupport').resolvePlayerIdentity(first?.saveId);
      } catch (e) { /* 玩家身份解析失败不阻塞 */ }

      // 1. 参与者集 = 所有源珠 subjectiveVersions 的 key 并集
      const participantIds = new Set();
      for (const b of sourceBeads) {
        for (const [charId] of this._subjectiveVersionEntries(b)) participantIds.add(String(charId));
      }
      if (!participantIds.size) return versions;

      // 2. 角色名解析（失败降级为 ID）+ 本命卦（月-A/年-A 模板需卦象）
      let nameMap = new Map();
      let hexagramMap = new Map();
      let charMap = new Map();   // E3-PROMPT Step2：char 文档映射（先天爻辞素材）
      try {
        const chars = await Character.find({ _id: { $in: [...participantIds] } })
          .select('name characterName congenital.hexagram.name congenital.sixYao').lean();
        charMap = new Map(chars.map(c => [String(c._id), c]));
        nameMap = new Map(chars.map(c => [String(c._id), c.characterName || c.name]));
        hexagramMap = new Map(chars.map(c => [
          String(c._id),
          c.congenital?.hexagram?.name || ''
        ]));
      } catch (e) {
        Logger.warn(`[Consolidation] ${label}视角角色名解析失败（降级为 ID）:`, e.message);
      }

      // E3-PROMPT Step2：显影整档读一次共享（反审 R3——勿 per-character 读）——上一级显影素材（融合重画）
      let saveDoc = null;
      try {
        const { UserSave } = require('../../models');
        saveDoc = await UserSave.findById(first?.saveId).lean();
      } catch (e) { /* 显影素材查询失败不阻塞 */ }

      // 3. 逐角色并行凝练（fail-open per 角色）
      await Promise.all([...participantIds].map(async (charId) => {
        try {
          // 素材过滤（memoryFilter）：只取她参与且视角非空的源珠
          const herBeads = sourceBeads.filter(b =>
            this._subjectiveVersionEntries(b).some(([k, v]) => String(k) === charId && v?.viewpoint));
          if (!herBeads.length) return; // 无参与珠（或视角空）→ 跳过，不生成空视角

          // 她的上一层视角序列（按游戏内时序标注）
          const viewpoints = herBeads.map(b => {
            const v = this._subjectiveVersionEntries(b).find(([k]) => String(k) === charId)?.[1];
            return `${unitLabel(b)}：${v.viewpoint}`;
          });

          const charName = nameMap.get(charId) || charId;
          const hexagram = hexagramMap.get(charId) || '';
          // E3-PROMPT Step2：先天爻辞单行（八·锚）+ 上一级显影（九·当前态）——融合重画素材
          const charDoc = charMap.get(charId) || {};
          const sixYao = (charDoc.congenital && charDoc.congenital.sixYao) || [];
          const congenitalSixYaoText = sixYao.map(y => '·' + (y.position || '') + '：' + (y.physicalDetail || '')).join('\n');
          const charState = (saveDoc && saveDoc.data && saveDoc.data.characterStates && saveDoc.data.characterStates[charId]) || {};
          const previousManifestation = (charState.houtian && charState.houtian.manifestations) || {};
          const prompt = buildPrompt({ charName, hexagram, objectiveSummary, viewpoints, playerIdentity, congenitalSixYaoText, previousManifestation });
          if (!prompt) return;

          // 侦察补强：视角 Prompt 全文落盘（同 perspective 链路，调用前落盘）
          try {
            require('../promptAuditService').logFullPrompt('condensation-prompts.log', {
              type: perspectiveType, character: charName,
              saveId: first.saveId, gameId: first.gameId, sourceBeads: herBeads.length
            }, (prompt.system || '') + '\n' + (prompt.user || ''));
          } catch (e) { /* 静默 */ }

          const text = await modelProvider.condense(prompt, {
            aiConfig,
            temperature: 0.7,
            maxTokens: 5000,
            timeout: 180000,
            jsonMode: true   // Y-E3：双产物（viewpoint + monthYaoReview/yearYaoReview 累积复核）
          });
          // Y-E3（2026-08-25）：月/年复核解析——通用复核应用（label→level 映射；元会运世 era+ 接口预留）
          const raw = (typeof text === 'string' ? text : '').trim();
          let viewpoint = raw;
          try {
            const parsed = JSON.parse(raw);
            const levelMap = { '月': 'month', '年': 'year', '世': 'era', '运': 'cycle', '会': 'epoch', '元': 'origin' };
            const level = levelMap[label] || 'month';
            const reviewKey = level + 'YaoReview';
            const review = parsed?.[reviewKey];
            // 实测观测检查点（2026-08-27，E3 月锁定专测批次）：复核响应此前从不落盘——
            // condensation 日志只记请求，「touched 判定」不可事后分辨（TEST-GUIDE §七 三嫌疑考古结论）
            const _ynorm = this._normYaoPosition(review && review.yaoPosition);
            try {
              const { probe } = require('../../utils/probeLogger');
              probe('爻变-收到复核', '角色=' + charName + '(' + charId + ') level=' + level + ' touched=' + (review && review.touched === true) + ' yao=' + (review && review.yaoPosition) + '→归一' + _ynorm + ' 源=json解析');
            } catch (_) { /* 埋点静默 */ }
            if (review?.touched === true && _ynorm !== null) {
              review.yaoPosition = _ynorm;   // 实测修复：中文序数→整数爻位（否则 applyDayReview 判 invalid-yao 静默拒）
              const _sp = sourceBeads[0]?.spacetime;
              await this._applyConsolidationReview({ saveId: sourceBeads[0]?.saveId || '', charId, charName, hexagram, review, level, monthKey: (_sp && _sp.year != null && _sp.month != null) ? (_sp.year + '-' + _sp.month) : '', gameTime: _sp });
            }
            viewpoint = String(parsed?.perspective || parsed?.viewpoint || '').trim() || raw;
          } catch (e) {
            // 实测观测检查点（2026-08-27）：解析失败也曾静默——截断/非JSON分不清（三嫌疑考古结论之二）
            try {
              const { probe } = require('../../utils/probeLogger');
              probe('爻变-收到复核', '角色=' + charName + '(' + charId + ') level=' + level + ' 解析失败(' + String(e && e.message || e).slice(0, 60) + ') raw头=' + raw.slice(0, 40));
            } catch (_) { /* 埋点静默 */ }
            // 非 JSON：以 { 开头（疑似截断 JSON）→ 融合抢救（提取 perspective + review 标量——
            // E3-PROMPT Step5 2026-08-25 扩展：静默丢失修复 + 抗转义）；纯文本 → 整段当 viewpoint（旧行为降级）
            if (raw.startsWith('{')) {
              const salvaged = this._salvagePerspectiveJson(raw, reviewKey);
              if (salvaged) {
                const _msyn = this._normYaoPosition(salvaged.review && salvaged.review.yaoPosition);
                if (salvaged.review && salvaged.review.touched === true && _msyn !== null) {
                  salvaged.review.yaoPosition = _msyn;   // 实测修复：月级抢救路径同样归一化
                  await this._applyConsolidationReview({ saveId: sourceBeads[0]?.saveId || '', charId, charName, hexagram, review: salvaged.review, level, gameTime: sourceBeads[0]?.spacetime });
                  try {
                    const { probe } = require('../../utils/probeLogger');
                    probe('爻变-抢救', '角色=' + charName + '(' + charId + ') ' + level + '复核截断抢救→提取爻位=' + salvaged.review.yaoPosition);
                  } catch (_) { /* 埋点静默 */ }
                }
                viewpoint = salvaged.perspective;
              } else {
                viewpoint = '';
              }
            } else {
              viewpoint = raw;
            }
          }
          if (viewpoint) {
            // 与日珠 subjectiveVersions 同字段语义（契约跨层一致）；
            // emotion/memoryTriggered/hexagramShift/moodDelta 月/年凝练暂无来源，空值占位
            versions[charId] = {
              viewpoint,
              emotion: '',
              memoryTriggered: [],
              hexagramShift: '',
              moodDelta: ''
            };
          }
        } catch (charErr) {
          Logger.warn(`[Consolidation] ${label}视角生成失败（跳过 ${charId}）:`, charErr.message);
          require('../../utils/aiCallErrorLog').logAiCallError({
            source: errorSource,
            character: charId,
            saveId: first.saveId, gameId: first.gameId,
            error: charErr
          });
        }
      }));

      Logger.info(`[Consolidation] ${label}视角生成完成: ${Object.keys(versions).length}/${participantIds.size} 角色`);
    } catch (err) {
      Logger.warn(`[Consolidation] ${label}视角生成整体失败（降级为无视角）:`, err.message);
    }
    return versions;
  },
  /**
   * 月珠逐角色凝练（TD-P40P0）：素材=她参与的日珠的日视角序列
   * @see _generateLayerSubjectiveVersions
   */
  async _generateMonthSubjectiveVersions(dayBeads, objectiveSummary, aiConfig) {
    return this._generateLayerSubjectiveVersions(dayBeads, objectiveSummary, aiConfig, {
      label: '月',
      perspectiveType: 'month-perspective',
      errorSource: 'ConsolidationEngine.monthPerspective',
      unitLabel: (b) => (b.spacetime?.day != null ? `第${b.spacetime.day}日` : '某日'),
      buildPrompt: ({ charName, hexagram, objectiveSummary, viewpoints, playerIdentity, congenitalSixYaoText, previousManifestation }) =>
        modelProvider.buildMonthPerspectivePrompt({ charName, hexagram, objectiveSummary, dayViewpoints: viewpoints, playerIdentity, congenitalSixYaoText, previousManifestation })
    });
  },
  /**
   * 年珠逐角色凝练（TD-P40P1）：素材=她参与的月珠的月视角序列
   * 素材链传递：她的辰珠记忆 → 日视角 → 月视角 → 年视角（月视角随 participant 月珠传入本层）。
   * @see _generateLayerSubjectiveVersions
   */
  async _generateYearSubjectiveVersions(monthBeads, objectiveSummary, aiConfig) {
    return this._generateLayerSubjectiveVersions(monthBeads, objectiveSummary, aiConfig, {
      label: '年',
      perspectiveType: 'year-perspective',
      errorSource: 'ConsolidationEngine.yearPerspective',
      unitLabel: (b) => (b.spacetime?.month != null ? `第${b.spacetime.month}月` : '某月'),
      buildPrompt: ({ charName, hexagram, objectiveSummary, viewpoints, playerIdentity, congenitalSixYaoText, previousManifestation }) =>
        modelProvider.buildYearPerspectivePrompt({ charName, hexagram, objectiveSummary, monthViewpoints: viewpoints, playerIdentity, congenitalSixYaoText, previousManifestation })
    });
  },
  /**
   * 聚合 beadManifest（三态侧写）
   * @param {Array} beads - 源珠子数组
   * @returns {Object|undefined} beadManifest 对象
   */

  __meta: { domain: 'C·爻变复核链与角色/层主观视角（YAOENGINE 主场）', source: 'consolidationEngine.js#1017~1589', baseline: '662c9f79（W1 后体检版·3373 行）', batch: 'S4', methods: 9 }
};
