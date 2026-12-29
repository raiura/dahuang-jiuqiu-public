const Logger = require('../../../utils/logger');
const { probe } = require('../../../utils/probeLogger');
const WorldLocationService = require('../../worldLocationService');
const SceneTopologyService = require('../../sceneTopologyService');
const SceneNameResolver = require('../../sceneNameResolver');
const SaveStateService = require('../../saveStateService');
const XiangshuJudgmentService = require('../../xiangshuJudgmentService');
const xiangshuShadow = require('../../xiangshuShadow');
const celestialEngine = require('../../celestialEngine');

/**
 * 空间共位缘相规则（SPRINT-GUANWAI-P2 升级版）
 *
 * 触发条件（P2 双路径，TD-GUANWAI-P2-20260817）：
 *   - 两名重要 NPC 处于同一场景或相邻场景
 *   - 路径A（flags）：双方（或任一方）带 relationshipFlags → 概率按情感倾向
 *   - 路径B（judgment，GW-003 触发面扩展）：无 flags 时，双方卦象象数判定
 *     （XS-4 双方六亲）非空即触发；adjacent 距离额外要求对方当日在本场景
 *     有活动珠（activityMeta 碰撞信号）；概率 judgmented + 旺衰修正（XS-3）
 *
 * 输出：
 *   - 纯叙事 state_change / social 珠子
 *   - summary 六亲模板化（outputs.byRelation 优先于 sentiment 模板）
 *   - socialMeta 扩展 judgmentTendency/judgmentRelation/judgmentRelationReverse/judgmentStance
 *   - metadata.socialMeta 中不携带 favorDelta / trustDelta 等数值字段
 */
class SpatialAffinityRule {
  static get meta() {
    return {
      ruleId: 'spatialAffinity',
      name: '空间共位缘相',
      priority: 150,
      enabled: true,
      eventTypes: ['day_tick']
    };
  }

  static async isEligible(ctx) {
    const cfg = SpatialAffinityRule.config?.rule;
    if (!cfg?.enabled) return false;
    if (!ctx.saveId || !ctx.gameTime) return false;
    return true;
  }

  static async execute(ctx) {
    const { gameId, saveId, npcId, npc, gameTime, allImportantNPCs = [] } = ctx;
    const cfg = SpatialAffinityRule.config?.rule || {};
    // P1b 只读观测（概率重评）：不改概率/排序/随机数消费/写珠。
    const p1bProbe = (messageOrBuilder) => {
      try { probe('概率-样本', typeof messageOrBuilder === 'function' ? messageOrBuilder() : messageOrBuilder); } catch (_) { /* 观测不阻断：取值/拼串/落盘失败皆静默 */ }
    };
    const p1bFmt = (v) => (v === null || v === undefined) ? '-' : (typeof v === 'number' && Number.isFinite(v) ? String(Math.round(v * 10000) / 10000) : String(v));

    // GW-015 姊妹修复（2026-08-18 实证）：演化按日落地在跨天边界时辰（hour 0），
    // 而共位往往只在个别时辰窗发生（如实测 fixtures 全 NPC 仅时辰 9-11 齐聚野味轩）——
    // 只看当前时辰会系统性漏触发。改扫「当日共位时辰窗」：先看当前时辰，
    // 无共位则扫当日其余时辰，取首个有共位的时辰作为观测窗（珠子 spacetime 记该时辰）。
    const findNearbyAt = async (hour) => {
      const t = { ...gameTime, hour };
      const myLoc = await WorldLocationService.queryLocation({
        entityId: npcId,
        entityType: 'character',
        gameId,
        saveId,
        gameTime: t
      });
      if (!myLoc?.sceneId) return null;

      const others = allImportantNPCs.filter(id => id !== npcId);
      if (others.length === 0) return null;

      const otherLocs = await WorldLocationService.queryLocations(others, {
        gameId,
        saveId,
        gameTime: t
      });

      const nearby = [];
      const seen = { same_scene: 0, adjacent: 0, distant: 0 };
      for (const loc of otherLocs) {
        if (!loc.sceneId) continue;
        let distance = 'distant';
        if (loc.sceneId === myLoc.sceneId) {
          distance = 'same_scene';
        } else {
          const edge = await SceneTopologyService.getEdge(loc.sceneId, myLoc.sceneId, gameId);
          if (edge) distance = 'adjacent';
        }
        seen[distance] += 1;
        if (cfg.distanceThreshold?.[distance]) {
          nearby.push({ ...loc, distance });
        }
      }
      return { myLoc, nearby, hour, seen };
    };

    const currentHour = Number.isInteger(gameTime.hour) ? gameTime.hour : 0;
    // 扫完全日 12 时辰，优先取含 same_scene 共位的时辰窗（adjacent 窗可能被活动碰撞门槛拦死——
    // 实证：边界时辰 adjacent 共位 + 0 活动珠 → 全候选跳过；同日晚市 same_scene 反而可产珠）
    let window_ = null;      // 最终选窗
    let adjacentFallback = null; // 暂存首个 adjacent 窗
    let p1bNoWindowSeen = null; // 无窗时：当日「见过候选最多」那一窗的距离计数（只观测）
    let p1bNoWindowHour = null;
    // P1c · #7：全日 12 窗 seen 的窗口次汇总（只观测；同候选跨窗重复计窗次，不做 ID 去重）。
    // 原选窗仍走「首个 same_scene，break 语义」；这里只让扫描继续跑完，选窗结果不被后续窗改。
    const p1bDailySeen = { same_scene: 0, adjacent: 0, distant: 0 };
    let p1bDailyWindowCount = 0;
    const p1bSeenTotal = (s) => (s?.same_scene || 0) + (s?.adjacent || 0) + (s?.distant || 0);
    for (let h = 0; h < 12; h++) {
      const hour = h === 0 ? currentHour : (h === currentHour ? 0 : h);
      let w = null;
      try {
        w = await findNearbyAt(hour);
      } catch (err) {
        // 选窗未定时照原标题抛错（原语义）；选窗已定后的补观测读失败不得反过来改变主链结果。
        if (!window_) throw err;
        break;
      }
      if (!w) continue;
      p1bDailyWindowCount += 1;
      p1bDailySeen.same_scene += w.seen?.same_scene || 0;
      p1bDailySeen.adjacent += w.seen?.adjacent || 0;
      p1bDailySeen.distant += w.seen?.distant || 0;
      if (window_) continue; // 选窗已定（原 break）；只继续补 #7 的全日观测，不再改 window_
      if (w.nearby.length === 0) {
        if (!p1bNoWindowSeen || p1bSeenTotal(w.seen) > p1bSeenTotal(p1bNoWindowSeen)) {
          p1bNoWindowSeen = w.seen;
          p1bNoWindowHour = w.hour;
        }
        continue;
      }
      if (w.nearby.some(n => n.distance === 'same_scene')) { window_ = w; continue; }
      if (!adjacentFallback) adjacentFallback = w;
    }
    if (!window_) window_ = adjacentFallback;
    if (!window_) {
      const s = p1bNoWindowSeen || { same_scene: 0, adjacent: 0, distant: 0 };
      p1bProbe(() => `档=${saveId} 窗=- 远窗=${p1bNoWindowHour ?? '-'} 主体=${npcId}/${npc?.name || '-'} 邻近=0 同场=${s.same_scene || 0} 邻境=${s.adjacent || 0} 远=${s.distant || 0} 冷却=0 无判=0 无碰=0 可掷=0 胜者=- 情=- 关系=- 姿态=- 概率=- 随机=- 判=无窗 日窗=${p1bDailyWindowCount} 日同=${p1bDailySeen.same_scene} 日邻=${p1bDailySeen.adjacent} 日远=${p1bDailySeen.distant} | 候选=-`);
      return null;
    }
    const { myLoc, nearby } = window_;
    const p1bSeen = window_.seen || { same_scene: 0, adjacent: 0, distant: 0 };
    const p1bTrace = [];
    // 观测窗时辰：冷却判定、活动碰撞、珠子 spacetime 全部以此为准
    const effectiveGameTime = { ...gameTime, hour: window_.hour };

    // 冷却窗口（GW-20260817-015 雷定音 2026-08-18：游戏时间基准，非真实时间）：
    // 快进/批量推进时真实时间几乎不流逝，Date.now() 冷却会让整个模拟周最多产 1 颗/关系对。
    // 改以游戏时辰差判定（daysPerMonth 缺省 30，与 timeEngine 同口径）。
    const cooldownHours = cfg.cooldownHours ?? 6;
    const DAYS_PER_MONTH = 30;
    const absGameHours = (t) => t && Number.isInteger(t.year)
      ? ((((t.year - 1) * 12 + ((t.month || 1) - 1)) * DAYS_PER_MONTH + ((t.day || 1) - 1)) * 12 + (t.hour || 0))
      : null;
    const nowAbs = absGameHours(effectiveGameTime);
    const p1bLastGame = (t) => {
      // 与 absGameHours 同一有效性口径；非法 month/day/hour 的 NaN/0 不能被显示成看似有效的时辰。
      if (!t || !Number.isInteger(t.year) || !Number.isFinite(absGameHours(t))) return '-';
      return `${t.year}-${p1bFmt(t.month || 1)}-${p1bFmt(t.day || 1)}/${p1bFmt(t.hour || 0)}`;
    };

    // P2 判定素材（象数路径共享，零 AI 纯查表）：场景卦象 + 时辰五行（一次取齐）
    const sceneDoc = ctx.Scene
      ? await ctx.Scene.findOne({ gameId, sceneId: myLoc.sceneId }).lean().catch(() => null)
      : null;
    const hourElement = celestialEngine.deriveHourHexagram(window_.hour).element;

    // 按关系倾向排序，优先取最极端的一条，避免同一 tick 输出过多珠子
    const scored = [];
    for (const other of nearby) {
      // P1c · #6：每个 nearby 候选都带上「上次同对 socialMeta 珠时辰 / 与本次间隔 / 口径来源」。
      // 只供观测；冷却判定仍走下面原来的分支与阈值。
      let p1bLast = '-';
      let p1bGap = '-';
      let p1bGapSrc = '-';
      const recent = await ctx.ChronicleV2.findOne({
        gameId,
        saveId,
        ownerType: 'character',
        ownerId: npcId,
        eventType: { $in: ['state_change', 'social'] },
        'metadata.socialMeta.relatedNPC': other.entityId
      }).sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1 }).lean();
      if (recent) p1bLast = p1bLastGame(recent.spacetime);
      if (recent && nowAbs !== null) {
        const beadAbs = absGameHours(recent.spacetime);
        if (beadAbs !== null) {
          const gap = nowAbs - beadAbs;
          if (Number.isFinite(gap)) {
            p1bGap = gap;
            p1bGapSrc = 'game';
            if (gap < cooldownHours) {
              p1bTrace.push({ id: other.entityId, status: '冷却', distance: other.distance, lastGame: p1bLast, gapHours: p1bGap, gapSrc: p1bGapSrc, cooldownWindow: cooldownHours });
              continue;
            }
          }
        }
      } else if (recent && nowAbs === null) {
        // gameTime 缺年份等异常：回退真实时间冷却（防无限连发）
        if (recent.createdAt) {
          const gapMs = Date.now() - new Date(recent.createdAt).getTime();
          if (Number.isFinite(gapMs)) {
            p1bGap = gapMs / 3600000;
            p1bGapSrc = 'wall';
          }
          if (gapMs < cooldownHours * 60 * 60 * 1000) {
            p1bTrace.push({ id: other.entityId, status: '冷却', distance: other.distance, lastGame: p1bLast, gapHours: p1bGap, gapSrc: p1bGapSrc, cooldownWindow: cooldownHours });
            continue;
          }
        }
      }
      const p1bWithGap = (row) => ({ ...row, lastGame: p1bLast, gapHours: p1bGap, gapSrc: p1bGapSrc, cooldownWindow: cooldownHours });

      const sentiment = await this._classifySentiment({ saveId, npcId, otherId: other.entityId, cfg });
      const flagsProb = cfg.probability?.[sentiment];

      // 路径A：flags 概率有效 → 照旧（judgment 仍算出作 socialMeta 素材透传）
      // ⚠️ DEPRECATED（GW-20260817-014，契约暗卫 R1 实证）：flags 字符串数组被
      // userSave.characterStates 子 Schema（布尔对象）剥除，生产上 _classifySentiment
      // 恒返回 neutral、本分支永不成立——唯一活路是路径B。保留待雷定音处置。
      if (flagsProb > 0) {
        p1bTrace.push(p1bWithGap({ id: other.entityId, status: '可掷A', distance: other.distance, sentiment, prob: flagsProb }));
        scored.push({ ...other, sentiment, prob: flagsProb, judgment: null, needsJudgmentMeta: true });
        continue;
      }

      // 路径B（GW-003 触发面扩展）：无 flags → 象数双方判定触发
      // 边界暗卫 S2：候选文档缓存，胜者不再二次 findById
      const otherDoc = await ctx.Character.findById(other.entityId).lean();
      const judgment = XiangshuJudgmentService.judgeMutualInteraction({
        npcHexagram: npc?.congenital?.hexagram,
        otherHexagram: otherDoc?.congenital?.hexagram,
        sceneHexagram: sceneDoc?.hexagram,
        hourElement
      });
      if (!judgment?.tendency) {
        p1bTrace.push(p1bWithGap({ id: other.entityId, status: '无判', distance: other.distance, sentiment: 'judgmented', relation: judgment?.relation || null, stance: judgment?.modifiers?.stance || null }));
        continue;
      }
      // adjacent 距离的活动碰撞信号：对方当日在本场景有活动珠（same_scene 共位直通）
      if (other.distance !== 'same_scene') {
        const collision = await ctx.ChronicleV2.findOne({
          gameId,
          saveId,
          ownerType: 'character',
          ownerId: other.entityId,
          'metadata.activityMeta.location': myLoc.sceneId,
          'spacetime.year': gameTime.year,
          'spacetime.month': gameTime.month,
          'spacetime.day': gameTime.day
        }).lean();
        if (!collision) {
          p1bTrace.push(p1bWithGap({ id: other.entityId, status: '无碰', distance: other.distance, sentiment: 'judgmented', relation: judgment.relation || null, stance: judgment.modifiers?.stance || null }));
          continue;
        }
      }

      // 概率：judgmented 基准 + 旺衰修正（主动发起 +，被动回应 −）
      const stance = judgment.modifiers?.stance || '平和';
      const stanceAdj = stance === '主动' ? 0.1 : (stance === '被动' ? -0.15 : 0);
      const prob = Math.max(0.05, (cfg.probability?.judgmented ?? 0.35) + stanceAdj);
      p1bTrace.push(p1bWithGap({ id: other.entityId, status: '可掷B', distance: other.distance, sentiment: 'judgmented', relation: judgment.relation || null, stance, prob }));
      scored.push({ ...other, sentiment: 'judgmented', prob, judgment, otherDoc });
    }
    const p1bLine = (fields) => {
      const counts = {
        cool: p1bTrace.filter(t => t.status === '冷却').length,
        noJudge: p1bTrace.filter(t => t.status === '无判').length,
        noColl: p1bTrace.filter(t => t.status === '无碰').length
      };
      const traceText = p1bTrace.map(t => [t.id, t.status, t.distance, t.sentiment || '-', t.relation || '-', t.stance || '-', p1bFmt(t.prob), t.lastGame || '-', p1bFmt(t.gapHours), t.gapSrc || '-', p1bFmt(t.cooldownWindow)].join(',')).join(';') || '-';
      return `档=${saveId} 窗=${effectiveGameTime.year}-${effectiveGameTime.month}-${effectiveGameTime.day}/${window_.hour} 主体=${npcId}/${npc?.name || '-'} ` +
        `邻近=${nearby.length} 同场=${p1bSeen.same_scene || 0} 邻境=${p1bSeen.adjacent || 0} 远=${p1bSeen.distant || 0} ` +
        `冷却=${counts.cool} 无判=${counts.noJudge} 无碰=${counts.noColl} ${fields} ` +
        `日窗=${p1bDailyWindowCount} 日同=${p1bDailySeen.same_scene} 日邻=${p1bDailySeen.adjacent} 日远=${p1bDailySeen.distant} | 候选=${traceText}`;
    };
    if (scored.length === 0) {
      p1bProbe(() => p1bLine('可掷=0 胜者=- 情=- 关系=- 姿态=- 概率=- 随机=- 判=无可掷'));
      return null;
    }

    scored.sort((a, b) => b.prob - a.prob);
    const target = scored[0];
    const roll = Math.random();
    const rejected = roll >= target.prob;
    p1bProbe(() => p1bLine(`可掷=${scored.length} 胜者=${target.entityId} 情=${target.sentiment || '-'} 关系=${target.judgment?.relation || '-'} 姿态=${target.judgment?.modifiers?.stance || '-'} 概率=${p1bFmt(target.prob)} 随机=${roll} 判=${rejected ? '拒' : '中'}`));
    if (rejected) return null;

    // 边界暗卫 S2：路径B 候选已在循环内取过文档，胜者复用不二次查询
    const otherNPC = target.otherDoc || await ctx.Character.findById(target.entityId).lean();
    // flags 路径补 judgment 素材（socialMeta 透传，不影响触发）
    if (target.needsJudgmentMeta && !target.judgment) {
      target.judgment = XiangshuJudgmentService.judgeMutualInteraction({
        npcHexagram: npc?.congenital?.hexagram,
        otherHexagram: otherNPC?.congenital?.hexagram,
        sceneHexagram: sceneDoc?.hexagram,
        hourElement
      });
    }
    // GW-013 工序4：展示名统一走 SceneNameResolver（拼音尾段永不进文案）
    const sceneName = await SceneNameResolver.resolve(gameId, myLoc.sceneId);
    // P2：六亲模板（byRelation）只在象数路径使用；flags 路径照旧走 sentiment 模板
    // （flags 是作者显式关系信号，措辞优先；judgment 仅作 socialMeta 素材透传）
    const outputCfg = (target.sentiment === 'judgmented' && target.judgment?.templateKey && cfg.outputs?.byRelation?.[target.judgment.templateKey])
      || cfg.outputs?.[target.sentiment];
    if (!outputCfg) return null;

    // ★★I4b-1 winner-only 只读 shadow：不改 target/judgment/summary/metadata/recordBead/Math.random。
    //   facts 只收进一行既有 probeLogger（非 test 才落既有日志），抛错/缺卦一律不复写、不阻断。
    try {
      const shadow = xiangshuShadow.readNpcPairShadow({
        aHex: npc?.congenital?.hexagram,
        bHex: otherNPC?.congenital?.hexagram,
        at: effectiveGameTime
      });
      if (shadow) probe('象数-shadow', xiangshuShadow.formatNpcPairShadow(shadow));
    } catch (_) { /* shadow 永不阻断主线 */ }

    const summary = (outputCfg.summary || '')
      // 消费暗卫建议3：Character 缺 name 时回退占位词，ObjectId/entityId 永不进文案（F4 同族防御）
      .replace(/{npcName}/g, npc?.name || '其人')
      .replace(/{otherName}/g, otherNPC?.name || '对方')
      .replace(/{sceneName}/g, sceneName);

    Logger.info(`[SpatialAffinityRule] ${npc?.name || npcId} 与 ${otherNPC?.name || target.entityId} 共位(${target.distance}) → ${target.sentiment}${target.judgment?.relation ? `/${target.judgment.relation}` : ''}`);
    probe('P2-交互珠', `${npc?.name || npcId} × ${otherNPC?.name || target.entityId} @${sceneName}（${target.distance}/${target.sentiment}${target.judgment?.relation ? `/${target.judgment.relation}` : ''}）| ${summary}`);

    const bead = await ctx.helpers.recordBead({
      gameId,
      saveId,
      layer: 1,
      layerType: 'hour',
      spacetime: {
        year: effectiveGameTime.year,
        month: effectiveGameTime.month,
        day: effectiveGameTime.day,
        hour: window_.hour,
        // 契约暗卫 O1：与 rule-move/rule-activity 同契约——场景可回溯（冷层记忆按场景召回）
        sceneId: myLoc.sceneId
      },
      ownerType: 'character',
      ownerId: npcId,
      eventType: outputCfg.eventType || 'state_change',
      narrativeDensity: outputCfg.narrativeDensity || 'flesh',
      summary,
      // 纯叙事，不携带 favorDelta/trustDelta
      // SPRINT-32-P0：观外标记 + 耦合对象（潜龙之态——玩家入场时由坍缩层读取解压）
      metadata: {
        offstage: true,
        coupledWith: [target.entityId],
        source: 'EvolutionEngine',
        socialMeta: {
          relatedNPC: target.entityId,
          distance: target.distance,
          sentiment: target.sentiment,
          sceneId: myLoc.sceneId,
          relationshipEvent: '共位感应',
          // 契约暗卫 S4：judgmented 按六亲语义给建议标记（官鬼→戒备；余皆试探）；
          // ⚠️ suggestedFlags 目前无生产消费端（P1 遗留 dead 字段），仅作素材透传
          suggestedFlags: target.sentiment === 'positive' ? ['试探期']
            : (target.sentiment === 'judgmented' ? (target.judgment?.relation === '官鬼' ? ['戒备期'] : ['试探期']) : ['戒备期']),
          // P2：象数判定素材透传（XS-4 双方六亲；无判定数据时 null，fail-open 不阻断）
          judgmentTendency: target.judgment?.tendency || null,
          judgmentRelation: target.judgment?.relation || null,
          judgmentRelationReverse: target.judgment?.relationReverse || null,
          judgmentSceneRelation: target.judgment?.sceneRelation || null,
          judgmentStance: target.judgment?.modifiers?.stance || null
        }
      },
      userId: null
    });
    // ★TD-INTELSPREAD-T2（MASTER §五 T-2·雷 2026-11-23 定音）：告知**结构判定**——
    //   门槛（单向 relationshipTag）→ 候选短名单（近期 N 日+有内容+cap≤3·C-4 机器过滤）→ 镜像珠落 B 池。
    //   ★全机器·零 AI（判13：结构机器判·语义 AI 判——语义在 T-3 日复盘观结算）；★非阻塞（失败不影响交互珠）。
    await SpatialAffinityRule._maybeWriteTellMirror(ctx, {
      npc, npcId, target, otherNPC, bead, myLoc, sceneName, effectiveGameTime, outputCfg
    });
    return bead;
  }

  /**
   * ★TD-INTELSPREAD-T2 · 告知门槛（4.4 定音·单向 relationshipTag·fail-closed·纯函数免 mock 可测）
   *   A 认得 B = A 的 relationshipTags 里有 targetCharId=B（「我对你说」只需说话人认得对方；
   *   互指在玩家侧结构上恒假——NPC 的 tag 指不到存档级 UC ⇒ 不取互指案）。
   * @param {Object} p - { aTags: Array|null, targetId: String }
   * @returns {Boolean}
   */
  static canTellByTag({ aTags, targetId } = {}) {
    if (!Array.isArray(aTags) || !targetId) return false;
    const tid = String(targetId);
    return aTags.some(t => t && String(t.targetCharId) === tid);
  }

  /**
   * ★TD-INTELSPREAD-T2 · 候选短名单（4b 定音·纯函数免 mock 可测）
   *   规则：近 windowDays 游戏日内 + 有内容（summary 非空·非骨架语）+ cap≤3（最近优先·≤80 字全文落珠·判10）。
   *   ★骨架语判据**单源** `qianlongService.PRISTINE_MARKERS`（懒取·不复制）；
   *   ★C-4 机器过滤的三件可枚举件（subjective_sensing/tainted/mirrorOf）在**调用方查询**里过滤
   *     （本函数只吃已过闸的珠·保持纯函数）；
   *   ★told 珠可作候选（2 手链的种子·source='told' 不排除）；
   *   ★留位：excludeTags 钩子（作者级禁区标记出现时在此过滤·今日无枚举标记·TD-T2 §W-1 如实登记）。
   * @param {Object} p - { beads, nowDayAxis, windowDays=7, cap=3, toDayAxis }
   * @returns {Array<{entryId, summary}>}
   */
  static pickTellCandidates({ beads, nowDayAxis, windowDays = 7, cap = 3, toDayAxis } = {}) {
    if (!Number.isFinite(nowDayAxis) || typeof toDayAxis !== 'function') return [];
    const PRISTINE = require('../../qianlongService').PRISTINE_MARKERS || ['此段待叙事填充', '正在书写'];
    const arr = Array.isArray(beads) ? beads : [];
    const out = [];
    for (const b of arr) {
      if (!b) continue;
      const summary = String(b.summary || '').trim();
      if (!summary) continue;
      if (PRISTINE.some(m => summary.includes(m))) continue;          // 骨架语剔除
      const dayAxis = toDayAxis(b.spacetime || {});
      if (!Number.isFinite(dayAxis)) continue;
      if (dayAxis > nowDayAxis) continue;                              // 未来珠剔除（异常数据不传言）
      if (nowDayAxis - dayAxis > windowDays) continue;                 // 窗口外剔除
      out.push({ entryId: String(b.entryId || ''), summary: summary.slice(0, 80), _dayAxis: dayAxis });
    }
    out.sort((x, y) => y._dayAxis - x._dayAxis);                       // 最近优先
    return out.slice(0, cap).map(({ entryId, summary }) => ({ entryId, summary }));
  }

  /**
   * ★TD-INTELSPREAD-T2 · 告知结构判定（门槛→候选→镜像珠落 B 池·全机器零 AI·非阻塞）
   *   镜像珠 = B 侧的共位记录 + 告知候选载体（§TOLD-META 八键契约·T-3 复盘观在此珠上结算 toldHint）。
   *   ★可留痕可追溯（雷 2026-11-23 定音三件套）：mirrorOf 指回原交互珠 + 候选短名单全文摘要落珠；
   *   ★主客互换：summary 模板按 B 视角重写（{npcName}←B·{otherName}←A）。
   */
  static async _maybeWriteTellMirror(ctx, { npc, npcId, target, otherNPC, bead, myLoc, sceneName, effectiveGameTime, outputCfg } = {}) {
    try {
      const { gameId, saveId } = ctx;
      // ① 门槛（单向 tag·fail-closed；npc 未载 relationshipTags 时一次 findById 兜底）
      let aTags = Array.isArray(npc?.relationshipTags) ? npc.relationshipTags : null;
      if (aTags === null && ctx.Character) {
        const aDoc = await ctx.Character.findById(npcId).select('relationshipTags').lean().catch(() => null);
        aTags = Array.isArray(aDoc?.relationshipTags) ? aDoc.relationshipTags : [];
      }
      const gatePass = SpatialAffinityRule.canTellByTag({ aTags: aTags || [], targetId: target.entityId });
      const relation = target.judgment?.relation || '';
      if (!gatePass) {
        probe('告知-结构', `A=${npc?.name || npcId} B=${otherNPC?.name || target.entityId} 闸=拒 因=无关系标签 六亲=${relation || '-'}`);
        return;
      }
      // ② 候选短名单（近期 7 游戏日+有内容+cap≤3·C-4 三件可枚举过滤在查询里）
      const { toGameDayAxis } = require('../../../config/time-hierarchy');
      const nowDayAxis = toGameDayAxis(effectiveGameTime);
      const rawBeads = await ctx.ChronicleV2.find({
        gameId, saveId, ownerType: 'character', ownerId: npcId,
        eventType: { $ne: 'subjective_sensing' },          // 内心独白不外传
        'metadata.tainted': { $ne: true },                 // 1677 事故珠（照 CharacterAgent:418 成法）
        'metadata.claimsAudit.tainted': { $ne: true },     // 声明审计隔离键（新旧双键并存，不漏转告源）
        'metadata.mirrorOf': { $exists: false },           // 镜像珠不作谈资源（防"遇到谁"链空转）
        // ★D-1 案①（雷 2026-11-23 定音·两案并施）：**交互珠不作谈资**——
        //   「我们聊了」无信息内容，却是 AI 最自然的锚 ⇒ 选了它就只得**编**（真机两轮实证：
        //   what=「年末大集人多手杂」/「长公主行辕缺人手」皆当日语境演绎·源珠不载其言）。
        //   ★socialMeta 是交互珠/镜像珠独有标记（rule-move=movementMeta·rule-activity=activityMeta·互不相扰）。
        'metadata.socialMeta': { $exists: false }
      }).sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1 })
        .limit(50).select('entryId summary spacetime').lean();
      const candidates = SpatialAffinityRule.pickTellCandidates({
        beads: rawBeads, nowDayAxis, windowDays: 7, cap: 3, toDayAxis: toGameDayAxis
      });
      probe('告知-结构', `A=${npc?.name || npcId} B=${otherNPC?.name || target.entityId} 闸=过 候选=${candidates.length} 六亲=${relation || '-'}`);
      // ③ 镜像珠落 B 池（record 唯一写口链·主客互换·可追溯三件套之①②）
      const mirrorSummary = (outputCfg.summary || '')
        .replace(/{npcName}/g, otherNPC?.name || '其人')
        .replace(/{otherName}/g, npc?.name || '对方')
        .replace(/{sceneName}/g, sceneName);
      const viaTag = (aTags || []).find(t => t && String(t.targetCharId) === String(target.entityId));
      const mirror = await ctx.helpers.recordBead({
        gameId,
        saveId,
        layer: 1,
        layerType: 'hour',
        spacetime: {
          year: effectiveGameTime.year,
          month: effectiveGameTime.month,
          day: effectiveGameTime.day,
          hour: effectiveGameTime.hour,
          sceneId: myLoc.sceneId
        },
        ownerType: 'character',
        ownerId: target.entityId,
        eventType: outputCfg.eventType || 'state_change',
        narrativeDensity: outputCfg.narrativeDensity || 'flesh',
        summary: mirrorSummary,
        metadata: {
          offstage: true,
          coupledWith: [npcId],
          source: 'EvolutionEngine',
          socialMeta: { ...((bead && bead.metadata && bead.metadata.socialMeta) || {}), relatedNPC: npcId },
          mirrorOf: String(bead?.entryId || ''),
          tellCandidate: {
            from: String(npcId),
            candidates,
            gate: { kind: 'tag', via: String(viaTag?.tag || '') }
          }
        },
        userId: null
      });
      probe('告知-落珠', `镜像=${otherNPC?.name || target.entityId} 珠=${mirror?.entryId || '-'} mirrorOf=${bead?.entryId || '-'} 候选=${candidates.length}`);
    } catch (tellErr) {
      Logger.warn('[SpatialAffinityRule] 告知镜像珠写入失败（非阻塞）:', tellErr.message);
      try { probe('告知-落珠', `镜像失败 A=${npc?.name || npcId} B=${target?.entityId} 因=${String(tellErr.message).slice(0, 60)}`); } catch (_) { /* 探针静默 */ }
    }
  }

  /**
   * 判断 NPC 与另一 NPC 的情感倾向。
   * 只读取 relationshipFlags，不读取 favor/trust 数值。
   */
  static async _classifySentiment({ saveId, npcId, otherId, cfg }) {
    const npcState = await SaveStateService.getCharacterState(saveId, npcId) || {};
    const otherState = await SaveStateService.getCharacterState(saveId, otherId) || {};

    const npcFlags = this._extractFlagNames(npcState?.relationshipFlags);
    const otherFlags = this._extractFlagNames(otherState?.relationshipFlags);

    const posFlags = cfg.relationshipIndicators?.positive?.flags || [];
    const negFlags = cfg.relationshipIndicators?.negative?.flags || [];

    const hasPositive = posFlags.some(f => npcFlags.includes(f) || otherFlags.includes(f));
    const hasNegative = negFlags.some(f => npcFlags.includes(f) || otherFlags.includes(f));

    if (hasPositive) return 'positive';
    if (hasNegative) return 'negative';
    return 'neutral';
  }

  /**
   * GW-014 方案 D：flags 统一为开放词表对象 {flagName: count}，
   * 规整逻辑收敛于 SaveStateService.extractFlagNames（Map/对象/遗留数组/布尔三键全兼容）。
   */
  static _extractFlagNames(flags) {
    return SaveStateService.extractFlagNames(flags);
  }
}

SpatialAffinityRule.config = {};
module.exports = SpatialAffinityRule;
