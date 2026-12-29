const Logger = require('../utils/logger');
const celestialEngine = require('./celestialEngine');
const nayiaEngine = require('./nayiaEngine');
const xiangshuField = require('./xiangshuField');
const SceneNameResolver = require('./sceneNameResolver');
// ★TD-20260929-CALGUARD（E-1）：层锚占位形态判别走**唯一入口**（原式为 `bead.spacetime?.hour === -1`）
const { isLayerAnchorSpacetime } = require('../config/time-hierarchy');

// B09: 引入精确 tokenizer（优先使用），未安装时回退到启发式
let gptTokenizer = null;
try {
  gptTokenizer = require('gpt-tokenizer');
} catch (e) {
  Logger.warn('[PromptAssembler] gpt-tokenizer 未安装，将回退到启发式估算');
}

/**
 * PromptAssembler - 多视角 Prompt 渲染器（V2.1）
 * Task-2.5 追加：象数侧写注入壳
 *
 * 职责：接收六维上下文，渲染为多视角 Prompt 文本
 * 替代：旧 chronicleRenderer.js（V1 四段式渲染，SETTINGS-P2-2026-0722 已删除）
 *
 * V2.0 核心设计：
 *   - assemblePlayerPerspective: 玩家视角
 *   - assembleNPCPerspective: NPC 视角
 *   - assembleScenePerspective: 场景视角
 *   - assembleWorldPerspective: 世界视角
 *   - assemble: 统一入口（动态 Token 预算分配）
 */
class PromptAssembler {

  // DC-01 Phase 4: 取消 500 硬上限，默认提升至 8000；用户可通过 UserAIConfig.context.tokenBudget 自定义
  static DEFAULT_TOKEN_BUDGET = 8000;
  static YAO_TOKEN_BUDGET = 120;

  // 场景标记常量（TODO-0520-TRUNCATION：截断策略场景化预留）
  static SCENE_TYPE_MARKS = {
    COMBAT:  '战斗',   // 五行旺衰优先（战力相关）
    ROMANCE: '情感',   // 六亲关系优先（缘法相关）
    EXPLORE: '探索',   // 场景卦象优先（环境相关）
    MYSTERY: '悬疑',   // 动爻变卦优先（未知相关）
    DAILY:   '日常',   // 日辰天象优先（自然相关）
    DEFAULT: '默认'    // 现有硬编码优先级
  };

  // ★★TD-20261001-D8SWEEP（2026-10-01 负责人批「清理 D8 的尾巴」）——**删除**：
  //   此处原有 `static LAYER_NAMES = { 0:'刻', …, 8:'元' }`（号→中文 9 键·与
  //   `condensationChainService.js` 改前那份**逐字相同**）。删的两条判据（**我实读**）：
  //     ① **全仓零消费**：`LAYER_NAMES` 在 `backend/**` `js/**` `public/**` `tests/**` 的全部命中里，
  //        本文件的**只有本定义行**；`PromptAssembler.LAYER_NAMES` / `PromptAssembler['LAYER_NAMES']`
  //        字面命中 **0**；本文件内除定义行外零命中（`_formatSpacetimeLabel` 走 `switch (layerType)`，
  //        不读该表）⇒ 删它 = **零行为变化**。
  //     ② **它承载的语义另有其家**：「号 → 中文单字」今天由权威派生表
  //        `backend/config/time-hierarchy.js` 的 `LAYER_LABEL_BY_NUM` 承担（由两条根 reduce 而成），
  //        真消费面 `services/condensationChainService.js:156` / `services/memoryGalleryFormatter.js:60,73`
  //        已一律 `require` 它 ⇒ 本表是**同一概念又一份载体**（判例 ㉑ 单入口 / ⑥-8）。
  //   ★权威声明处（本批同批更新）= `docs/会典/66-世界数据治理层/04-天象与世界状态治理.md §3.2.1`。
  //   ★同族另一处（`services/consolidationEngine.js:73 this.layerNames`）**未删**——
  //     它含「洞察」、0 基、是**另一条轴**（旧凝练层级词表）⇒ 归"另一件事"，见 D8SWEEP 回执 §停手。

  static HOUR_NAMES = [
    '子', '丑', '寅', '卯', '辰', '巳',
    '午', '未', '申', '酉', '戌', '亥'
  ];

  /**
   * 格式化时空标签
   * @param {Object} spacetime - { year, month, day, hour }
   * @param {String} layerType - 层级类型
   * @returns {String} 格式化的时间标签
   */
  static _formatSpacetimeLabel(spacetime, layerType = 'hour') {
    if (!spacetime) return '';
    const { year, month, day, hour, hourName } = spacetime;
    // BATCH-E E-1：`hourName` 库存有「带时/裸」两种形状（判例㉑），此处**归一到裸地支**再自行补「时」。
    // 旧码直接取 `hourName` 又补「时」⇒ `hourName='子时'` 时渲染出 `子时时`（实封珠复盘 2026-09-17 捕获）。
    const HourName = require('../utils/hour-name');
    const hourDisplay = HourName.toBranch(hourName)
      || (hour !== undefined ? HourName.toBranch(this.HOUR_NAMES[hour]) : null)
      || (hour !== undefined ? hour : '');

    switch (layerType) {
      case 'hour':
        return `${year}年${month}月${day}日 ${hourDisplay}时`;
      case 'day':
        return `${year}年${month}月${day}日`;
      case 'month':
        return `${year}年${month}月`;
      case 'year':
        return `${year}年`;
      default:
        return `${year}年${month}月${day}日 ${hourDisplay}时`;
    }
  }

  /**
   * 截断文本至指定 Token 预算（精确截断，优先使用 gpt-tokenizer）
   * @param {String} text
   * @param {Number} maxTokens
   * @returns {String}
   */
  static _truncateToTokenBudget(text, maxTokens) {
    return this._truncateToTokenBudgetWithMeta(text, maxTokens).text;
  }

  /**
   * 截断文本并返回元数据（DC-01 Phase 5 可观测性）
   * @param {String} text
   * @param {Number} maxTokens
   * @returns {Object} { text, wasTruncated, originalTokens, finalTokens }
   */
  static _truncateToTokenBudgetWithMeta(text, maxTokens) {
    if (!text) return { text: '', wasTruncated: false, originalTokens: 0, finalTokens: 0 };

    // 精确截断（gpt-tokenizer 可用时）
    if (gptTokenizer) {
      try {
        const tokens = gptTokenizer.encode(text);
        const originalTokens = tokens.length;
        if (tokens.length <= maxTokens) {
          return { text, wasTruncated: false, originalTokens, finalTokens: originalTokens };
        }

        // 截断到 maxTokens - 3（预留 "..." 空间）
        const truncatedTokens = tokens.slice(0, Math.max(1, maxTokens - 3));
        let truncatedText = gptTokenizer.decode(truncatedTokens);
        const finalTokens = truncatedTokens.length;

        // 尝试在句子边界截断（避免截断在单词中间）
        const lastBoundary = Math.max(
          truncatedText.lastIndexOf('。'),
          truncatedText.lastIndexOf('！'),
          truncatedText.lastIndexOf('？'),
          truncatedText.lastIndexOf('.'),
          truncatedText.lastIndexOf('\n')
        );

        if (lastBoundary > truncatedText.length * 0.7) {
          const boundaryText = truncatedText.substring(0, lastBoundary + 1) + '...';
          // 二次校验：句子边界截断后可能重新超出预算
          try {
            if (gptTokenizer.encode(boundaryText).length <= maxTokens) {
              return { text: boundaryText, wasTruncated: true, originalTokens, finalTokens };
            }
          } catch (e) {
            Logger.warn('[PromptAssembler] 句子边界二次校验失败:', e.message);
          }
        }

        return { text: truncatedText + '...', wasTruncated: true, originalTokens, finalTokens };
      } catch (e) {
        Logger.warn('[PromptAssembler] gpt-tokenizer 截断失败，回退到启发式:', e.message);
      }
    }

    // 启发式回退
    const maxChars = maxTokens * 2;
    const originalTokens = this._estimateTokens(text);
    if (text.length <= maxChars) {
      return { text, wasTruncated: false, originalTokens, finalTokens: originalTokens };
    }
    const truncatedText = text.substring(0, maxChars - 3) + '...';
    return { text: truncatedText, wasTruncated: true, originalTokens, finalTokens: this._estimateTokens(truncatedText) };
  }

  /**
   * 格式化珠子为单行摘要
   * @param {Object} bead - 珠子对象
   * @returns {String}
   */
  static _formatBeadSummary(bead) {
    // QMZ-20260907-004（邵雍层级距离·draft 定案·Q1 方案A）：框架珠/凝练珠（带 ageTag）走邵雍层级标签，
    // 不再用 _formatSpacetimeLabel 的 year/month/day 拼「X年X月X日 X时」（那会还原成「10年1月1日 映时」）。
    // ageTag 来自 qianlongService.generateFrameworkBeads（第N运/第N世·相对生命序数）；
    // distanceYears 由 chronicleQueryEngineV2.queryContext 注入（数据层 toTotalYears 归一·距现在整数年）。
    // ★ 2026-09-08 雷预警新问题：事件珠（yaobian）也带 ageTag，但其 spacetime 是「平铺绝对年+具体月日」
    //   （下钻到月·日·自带坐标·如 {year:1267420,month:3,day:12,hour:0}）——只认「层锚占位」(spacetime.hour===-1)
    //   的走邵雍标签；事件珠(hour>=0·有具体时辰)必须走 _formatSpacetimeLabel 显示具体日期，勿误当框架珠。
    // ★★TD-20260929-CALGUARD（E-1）：`hour === -1` 已具名为 `isLayerAnchorSpacetime`（唯一入口）。
    //   ★**`bead.ageTag &&` 那半必须保留**——谓词只替换 `hour === -1` 这一半：
    //     事件珠（yaobian）**也带 `ageTag`**，若把前半去掉，就会把「平铺绝对年+具体月日」的
    //     事件珠误当框架珠（正是上面 2026-09-08 雷预警的病灶）。
    if (bead && bead.ageTag && isLayerAnchorSpacetime(bead.spacetime)) {
      return this._formatQianlongLabel(bead);
    }
    const timeLabel = this._formatSpacetimeLabel(bead.spacetime, bead.layerType);
    // GW-013 工序4：展示名走 SceneNameResolver 同步缓存；冷缓存/未命中时省略场景标签（拼音永不进文案）
    const resolved = bead.spacetime?.sceneId
      ? SceneNameResolver.resolveSync(bead.gameId, bead.spacetime.sceneId)
      : '';
    const sceneLabel = resolved && resolved !== '某处' ? `·${resolved}` : '';
    const summary = bead.summary || '';

    if (timeLabel) {
      return `${timeLabel}${sceneLabel}：${summary}`;
    }
    return summary;
  }

  /**
   * 邵雍皇极经世层级标签（QMZ-20260907-004·draft 定案·Q1 方案A）
   * 框架珠时间锚 = ageTag（第N运/第N世·相对生命序数）+ distanceYears（距现在整数年·数据层注入）。
   * 例：皇极·第4运 —— 距现在约 1920 年
   * 注（Q2·候推）：目前「整数年」；元会运世换算最终形态（分层对比 vs 年对比）待推进，此处标注。
   * 注（Q4·本次不动）：不上 timeMode/判别字段——起点在 chronicleQueryEngineV2 坐标归一，够修当前问题。
   * @param {Object} bead - 含 ageTag（必）+ distanceYears（可选）
   * @returns {String}
   */
  static _formatQianlongLabel(bead) {
    const ageTag = (bead && bead.ageTag) || '';
    const distanceYears = bead && typeof bead.distanceYears === 'number' && bead.distanceYears > 0
      ? ` —— 距现在约 ${bead.distanceYears} 年`
      : '';
    return `皇极·${ageTag}${distanceYears}`;
  }

  /**
   * 组装玩家视角 Prompt 段落
   * 内容：玩家近期经历、关键记忆、关系变化
   * @param {Object} context - 六维上下文
   * @param {Number} tokenBudget - Token 预算（默认 120）
   * @returns {String} Prompt 文本
   */
  static assemblePlayerPerspective(context, playerFunnel = null, tokenBudget = 120, truncatedSections = null) {
    const { immediate, recentDays } = context;
    // GW-021⑵（2026-08-19 雷定音·补全 2026-09-02 雷缉「AI又扮演玩家」）：玩家经历段标题同步用自定义角色名
    // （如「荒逆的经历与行为」），不再统一叫「你的经历与行为」——第二人称「你」在导演/多角色叙事里
    // 把 AI 锚成「我就是那个你=玩家」，违反契约8/8.5（不得生成玩家台词/动作/内心）。
    // 与 assemblePlayerHexagram(:1264 用 playerName) 同源；无角色名退化为「玩家」（第三者，非第二人称）。
    const playerName = (context && context.playerName && String(context.playerName).trim()) || '玩家';

    const entries = [];
    const maxEntries = 3;

    // === 基础层：immediate + recentDays（保留V2.1逻辑）===
    // TD-QMZ-PRE2 F2-4（雷定音 2026-08-10）：GAP-A 修复——玩家视角段只应含玩家自己的经历。
    // 此前 context 来自场景六维 queryContext（eventType:'dialogue' 混查），会把场景内
    // character 角色珠（角色观法）也拉进【你的经历与行为】，导致「银蕊感知：…」串入玩家视角
    // （7845 存档实证）。此处消费端过滤 ownerType='player'，宁缺毋滥（不降级混入他者视角）。
    if (immediate && immediate.length > 0) {
      for (const bead of immediate.filter(b => b.ownerType === 'player').slice(0, maxEntries)) {
        entries.push(`- ${this._formatBeadSummary(bead)}`);
      }
    }

    if (recentDays && recentDays.length > 0) {
      for (const bead of recentDays.filter(b => b.ownerType === 'player').slice(0, maxEntries - entries.length)) {
        if (entries.length >= maxEntries) break;
        const prefix = bead._degraded ? '[日摘要] ' : '';
        entries.push(`- ${prefix}${this._formatBeadSummary(bead)}`);
      }
    }

    // === 增强层1：行为模式感知（第三层专属）===
    if (playerFunnel?.playerExperiences?.patternDescriptions?.length > 0) {
      entries.push('');
      entries.push(`【${playerName}的一贯倾向】`);
      for (const desc of playerFunnel.playerExperiences.patternDescriptions.slice(0, 2)) {
        entries.push(`• ${desc}`);
      }
    }

    // === 增强层2：后天观法匹配（第二层）===
    if (playerFunnel?.sources?.aura?.length > 0) {
      entries.push('');
      entries.push(`【${playerName}的后天观法在悄然偏移】`);
      for (const bead of playerFunnel.sources.aura.slice(0, 2)) {
        entries.push(`• ${this._formatBeadSummary(bead)}`);
      }
    }

    // === 增强层3：象数共振（第四层）===
    if (playerFunnel?.sources?.xiang?.length > 0) {
      entries.push('');
      entries.push('【与往昔同卦象时刻的呼应】');
      for (const bead of playerFunnel.sources.xiang.slice(0, 1)) {
        entries.push(`• ${this._formatBeadSummary(bead)}`);
      }
    }

    if (entries.length === 0) {
      return '';
    }

    const content = entries.join('\n');
    const truncateResult = this._truncateToTokenBudgetWithMeta(content, tokenBudget - 10);
    if (truncateResult.wasTruncated && Array.isArray(truncatedSections)) {
      truncatedSections.push({ section: `${playerName}的经历与行为`, originalTokens: truncateResult.originalTokens, finalTokens: truncateResult.finalTokens });
    }

    return `【${playerName}的经历与行为】\n${truncateResult.text}`;
  }

  /**
   * 组装 NPC 视角 Prompt 段落
   * 内容：NPC 自身经历、对玩家的认知、活跃悬钩
   * @param {Object} context - 六维上下文
   * @param {String} npcName - NPC 名称
   * @param {Number} tokenBudget - Token 预算（默认 120）
   * @returns {String} Prompt 文本
   */
  static assembleNPCPerspective(context, npcName, tokenBudget = 120, truncatedSections = null) {
    const { experiences, essence } = context;

    if (!npcName) return '';

    const entries = [];
    const maxEntries = 3;

    if (experiences && experiences.length > 0) {
      for (const bead of experiences.slice(0, maxEntries)) {
        const impactScore = bead.experienceMeta?.impactScore
          ? ` [冲击:${bead.experienceMeta.impactScore.toFixed(1)}]`
          : '';
        entries.push(`- ${this._formatBeadSummary(bead)}${impactScore}`);
      }
    }

    if (essence && essence.length > 0) {
      for (const bead of essence.slice(0, maxEntries - entries.length)) {
        if (entries.length >= maxEntries) break;
        entries.push(`- ${this._formatBeadSummary(bead)}`);
      }
    }

    const hooks = this._extractActiveHooks(context);
    if (hooks.length > 0) {
      const hookLines = hooks.slice(0, 2).map(h => {
        const urgencyLabel = h.urgency === 'high' ? '【紧迫】' : '';
        return `- ${urgencyLabel}[悬钩] ${h.description}`;
      });
      entries.push(...hookLines);
    }

    if (entries.length === 0) {
      return '';
    }

    const content = entries.join('\n');
    const truncateResult = this._truncateToTokenBudgetWithMeta(content, tokenBudget - 10);
    if (truncateResult.wasTruncated && Array.isArray(truncatedSections)) {
      truncatedSections.push({ section: `${npcName}的近期状态`, originalTokens: truncateResult.originalTokens, finalTokens: truncateResult.finalTokens });
    }

    return `【${npcName}的近期状态】\n${truncateResult.text}`;
  }

  /**
   * 从上下文中提取活跃悬钩
   * @param {Object} context - 六维上下文
   * @returns {Array} 悬钩数组
   */
  static _extractActiveHooks(context) {
    const hooks = [];
    const urgencyOrder = { immediate: 0, high: 1, medium: 2, low: 3 };

    const sources = [
      ...(context.experiences || []),
      ...(context.essence || [])
    ];

    for (const bead of sources) {
      if (bead.hooks && bead.hooks.length > 0) {
        for (const hook of bead.hooks) {
          if (hook.status === 'active') {
            hooks.push(hook);
          }
        }
      }
    }

    hooks.sort((a, b) => (urgencyOrder[a.urgency] || 2) - (urgencyOrder[b.urgency] || 2));
    return hooks;
  }

  /**
   * 组装场景视角 Prompt 段落
   * 内容：场景历史事件、环境氛围、在场角色
   * @param {Object} context - 六维上下文
   * @param {String} sceneName - 场景名称
   * @param {Number} tokenBudget - Token 预算（默认 80）
   * @returns {String} Prompt 文本
   */
  static assembleScenePerspective(context, sceneName, tokenBudget = 80, truncatedSections = null) {
    const { immediate, recentDays } = context;

    if (!sceneName) return '';

    const entries = [];
    const maxEntries = 2;

    const sceneBeads = immediate
      .filter(b => b.spacetime?.sceneId?.includes(sceneName) || b.locations?.some(l => l.sceneName?.includes(sceneName)))
      .slice(0, maxEntries);

    for (const bead of sceneBeads) {
      entries.push(`- ${this._formatBeadSummary(bead)}`);
    }

    if (recentDays && recentDays.length > 0 && entries.length < maxEntries) {
      for (const bead of recentDays.slice(0, maxEntries - entries.length)) {
        if (entries.length >= maxEntries) break;
        const prefix = bead._degraded ? '[日摘要] ' : '';
        entries.push(`- ${prefix}${this._formatBeadSummary(bead)}`);
      }
    }

    if (entries.length === 0) {
      return '';
    }

    const content = entries.join('\n');
    const truncateResult = this._truncateToTokenBudgetWithMeta(content, tokenBudget - 10);
    if (truncateResult.wasTruncated && Array.isArray(truncatedSections)) {
      truncatedSections.push({ section: `${sceneName}近日之事`, originalTokens: truncateResult.originalTokens, finalTokens: truncateResult.finalTokens });
    }

    return `【${sceneName}近日之事】\n${truncateResult.text}`;
  }

  /**
   * 组装场景视角 Prompt 段落（V2）
   *
   * 与 assembleScenePerspective 的区别：
   * - assembleScenePerspective: 从角色视角 context 中过滤场景珠子（伪场景视角）
   * - assembleScenePerspectiveV2: 接收场景视角六维上下文，真正注入场景珠子
   *
   * 内容来源：
   * - immediate: 场景及子场景最近发生的事（聚合子场景 L1）
   * - recentDays: 场景日级凝练产物（L2 场景日珠子）
   * - monthLog: 场景月级凝练产物（L3 场景月珠子）
   * - yearLog: 场景年级凝练产物（L4 场景年珠子）
   * - essence: 场景高影响事件（catastrophes / 高光时刻）
   * - experiences: 场景变爻经历
   *
   * @param {Object} sceneContext - 场景视角六维上下文
   * @param {String} sceneName - 场景名称
   * @param {Number} tokenBudget - Token 预算（默认 80）
   * @returns {String} Prompt 文本
   */
  static assembleScenePerspectiveV2(sceneContext, sceneName, tokenBudget = 80, truncatedSections = null) {
    if (!sceneContext || !sceneName) return '';
    const { immediate, recentDays, monthLog, yearLog, essence } = sceneContext;

    const entries = [];
    const maxEntries = 3;  // 比角色视角多 1 条，场景信息密度更高

    // ① 最近发生的事（immediate 聚合子场景）
    if (immediate && immediate.length > 0) {
      for (const bead of immediate.slice(0, maxEntries)) {
        const childTag = bead.metadata?.childSceneId ? '[子场景] ' : '';
        entries.push(`- ${childTag}${this._formatBeadSummary(bead)}`);
      }
    }

    // ② 日级场景志（recentDays）
    if (recentDays && recentDays.length > 0 && entries.length < maxEntries) {
      for (const bead of recentDays.slice(0, maxEntries - entries.length)) {
        if (entries.length >= maxEntries) break;
        const prefix = bead._degraded ? '[日摘要·降级] ' : '[日志] ';
        entries.push(`- ${prefix}${this._formatBeadSummary(bead)}`);
      }
    }

    // ③ 月级/年级场景志（monthLog / yearLog）——仅取 1 条
    if ((monthLog?.length > 0 || yearLog?.length > 0) && entries.length < maxEntries) {
      const logBead = monthLog?.[0] || yearLog?.[0];
      const prefix = logBead._degraded ? '[月/年摘要·降级] ' : '[月/年志] ';
      entries.push(`- ${prefix}${this._formatBeadSummary(logBead)}`);
    }

    // ④ 场景高影响事件（essence）——仅取 1 条，标注为"传说"
    if (essence && essence.length > 0 && entries.length < maxEntries) {
      const bead = essence[0];
      const impact = bead.experienceMeta?.impactScore >= 0.8 ? '[传说] ' : '[旧事] ';
      entries.push(`- ${impact}${this._formatBeadSummary(bead)}`);
    }

    if (entries.length === 0) {
      return '';
    }

    const content = entries.join('\n');
    const truncateResult = this._truncateToTokenBudgetWithMeta(content, tokenBudget - 10);
    if (truncateResult.wasTruncated && Array.isArray(truncatedSections)) {
      truncatedSections.push({ section: `${sceneName}的往事`, originalTokens: truncateResult.originalTokens, finalTokens: truncateResult.finalTokens });
    }

    return `【${sceneName}的往事】\n${truncateResult.text}`;
  }

  /**
   * 组装世界视角 Prompt 段落（V2 升级）
   * 内容：宏观叙事、世界暗流、时代背景、天象变迁、年度大势
   * @param {Object} context - 六维上下文（角色视角，回退兼容）
   * @param {Number} tokenBudget - Token 预算（默认 60，V2 建议 80）
   * @param {Object} worldContext - 世界视角六维上下文（可选，V2 优先使用）
   * @returns {String} Prompt 文本
   */
  static assembleWorldPerspective(context, tokenBudget = 60, worldContext = null, truncatedSections = null) {
    // ═══ V2: 使用世界视角真实上下文 ═══
    if (worldContext) {
      return this._assembleWorldPerspectiveV2(worldContext, tokenBudget, truncatedSections);
    }

    // ═══ V1 回退: 使用角色视角的 monthLog/yearLog（遗留兼容）═══
    const { monthLog, yearLog } = context;

    const entries = [];
    const maxEntries = 2;

    if (monthLog && monthLog.length > 0) {
      for (const bead of monthLog.slice(0, maxEntries)) {
        const prefix = bead._degraded ? '[月摘要] ' : '';
        entries.push(`- ${prefix}${this._formatBeadSummary(bead)}`);
      }
    }

    if (yearLog && yearLog.length > 0 && entries.length < maxEntries) {
      for (const bead of yearLog.slice(0, maxEntries - entries.length)) {
        if (entries.length >= maxEntries) break;
        const prefix = bead._degraded ? '[年摘要] ' : '';
        entries.push(`- ${prefix}${this._formatBeadSummary(bead)}`);
      }
    }

    if (entries.length === 0) {
      return '';
    }

    const content = entries.join('\n');
    const truncateResult = this._truncateToTokenBudgetWithMeta(content, tokenBudget - 10);
    if (truncateResult.wasTruncated && Array.isArray(truncatedSections)) {
      truncatedSections.push({ section: '天下大势', originalTokens: truncateResult.originalTokens, finalTokens: truncateResult.finalTokens });
    }

    return `【天下大势】\n${truncateResult.text}`;
  }

  /**
   * 世界视角 Prompt V2 核心实现
   * 使用 queryWorldContext 返回的完整 8 维度
   *
   * 注意：worldContext.recentDays 已在 DialogueContextBuilder 层解包为裸数组，
   * 不再需要使用 `recentDays?.data?.length` 访问；immediate / essence 仍保持
   * `{ data: [...] }` 包装格式。
   */
  static _assembleWorldPerspectiveV2(worldContext, tokenBudget, truncatedSections = null) {
    const parts = [];
    let usedTokens = 10; // 【天下大势】标题

    const append = (text, maxTokens) => {
      if (!text) return;
      const tk = this._estimateTokens(text);
      if (usedTokens + tk > tokenBudget) {
        const remaining = tokenBudget - usedTokens - 5;
        if (remaining > 10) {
          const truncateResult = this._truncateToTokenBudgetWithMeta(text, remaining);
          if (truncateResult.wasTruncated && Array.isArray(truncatedSections)) {
            truncatedSections.push({ section: '天下大势', originalTokens: truncateResult.originalTokens, finalTokens: truncateResult.finalTokens });
          }
          text = truncateResult.text;
        } else {
          return;
        }
      }
      parts.push(text);
      usedTokens += this._estimateTokens(text);
    };

    // 0. 月势（GW-017 开闸·TD-TREND-W2-20260827·W2-1）
    // 数据源：queryWorldContext.monthLog（世界月珠；回退逻辑已在观外 P3 必修1 实证）
    // 顺序理由：整月大势的叙事分量高于心跳散料，故列段首；[近日天地] 保留为近貌通道
    // 哨点：S37-月势（渲染成功即打点）；截断走 append() 既有 truncatedSections 登记
    const { immediate, recentDays, celestial, trends, essence, monthLog } = worldContext;
    // TD-FACTIONREL-TL2：世界源流（天下大势潜龙珠·宏观过去态一行——"我们从哪里来"先于"最近如何"）
    // ★TL-5b（雷 2026-09-19 定音）：判据扩 recentEvents——框架珠缺而只有事件珠的档（或事件珠先建）近事不得整体跳过（暗渊 N-1）；
    //   源流行与近事行各自独立判有无数（互不劫持）；近事行走 append 既有 token 预算/截断登记（section 名沿用'天下大势'）
    const wp = worldContext.worldPast;
    if (wp && (wp.originTag || wp.epochTag || (Array.isArray(wp.recentEvents) && wp.recentEvents.length) || (Array.isArray(wp.fleshLines) && wp.fleshLines.length) || (Array.isArray(wp.eventFleshLines) && wp.eventFleshLines.length))) {
      if (wp.originTag || wp.epochTag) {
        append(`世界源流：大荒历元年至今·${[wp.originTag, wp.epochTag].filter(Boolean).join('·')}`, 14);
      }
      // 血脉行（★TL-7 world 侧·2026-09-24 雷排批 D-1）：天下框架珠血肉进叙事——纪律跨 owner 同构
      //   （势力侧血脉行先形：置源流后近事前——先讲从哪来·再讲最近如何）；digest 已截 120·渲染侧再截=双保险
      if (Array.isArray(wp.fleshLines) && wp.fleshLines.length) {
        append(`血脉：${wp.fleshLines.map((fl) => (fl.ageTag ? `${fl.ageTag}·` : '') + String(fl.flesh).slice(0, 120)).join('；')}`, 30);
      }
      // 走势行（★TL-9·雷 2026-09-28 定音「血脉讲我们从哪来·走势讲如今往哪走」）：骨架层域
      //   （origin/epoch/cycle/era/**year**·R1 纳 year）**进行中断面**（digest `trendLines`）进段。
      //   ★**位置=血脉行之后、近事行之前**——「过去（来路）→ 当下（走向）」成对，
      //   再往下才是"最近出了什么事"（近事/详述）。★**不得**移到大事详述之后：既有位次锚
      //   （`world-past-flesh.test.js` W11：`lines[last].startsWith('大事详述：')`）会红，且语序失对。
      //   有则渲·无则**整行不出**（空数组 ⇒ 零字符·诚实空态·既有四行逐字不动）；段名仍【天下大势】（不新开段）。
      //   ★本行字数上限 = `ChronicleQueryEngineV2.TREND_TRUNC`（**与 digest 同源·旋钮只此一处**）——
      //     R3 前此处**写死 160**、digest 放宽到 320 ⇒ 两个数不等长＝**第二个政策**（雷的"别钳太死"在提示词里没生效）；
      //     双保险**必须等长**才是保险（血脉行 120/120 即是等长先形）。真正的 token 卫生由段级 `tokenBudget` 兜。
      //   ★取常量用**懒加载 require**（照本文件既有先例·避免与 chronicleQueryEngineV2 循环依赖）；
      //     兜底字面量与常量**同为 320**（常量模块异常时行为不退化）。★调它只改 `TREND_*` 常量区（此处不判层）。
      if (Array.isArray(wp.trendLines) && wp.trendLines.length) {
        let trendTrunc = 320;
        try { trendTrunc = require('./chronicleQueryEngineV2').TREND_TRUNC || 320; } catch (_) { /* 常量不可达 ⇒ 用同值兜底 */ }
        append(`走势：${wp.trendLines.map((fl) => (fl.ageTag ? `${fl.ageTag}·` : '') + String(fl.flesh).slice(0, trendTrunc)).join('；')}`, 40);
      }
      // 天下近事行（★TL-5b 编辑器事件珠·只 summary 不 flesh——token 卫生·flesh 仍归编辑器/观测台读面）
      if (Array.isArray(wp.recentEvents) && wp.recentEvents.length) {
        append(`天下近事：${wp.recentEvents.map((e) => (e.summary || '') + (e.ageTag ? `（${e.ageTag}）` : '')).join('；')}`, 20);
      }
      // 大事详述行（★TL-8·雷 2026-09-28 定音）：编辑器事件珠**正文**（digest `eventFleshLines`）进段。
      //   ★位置=近事行**之后**（先给索引、再给正文——从概括到展开）；段名仍【天下大势】（不新开段）；
      //   既有源流/血脉/近事三行逐字不动。有则渲·无则整行不出（空数组 ⇒ 零字符）。
      //   digest 已截 160·此处再截 160=双保险（同血脉行先形）；★两截等长 ⇒ 只在**下游注入更长正文**时显现。
      if (Array.isArray(wp.eventFleshLines) && wp.eventFleshLines.length) {
        append(`大事详述：${wp.eventFleshLines.map((fl) => (fl.ageTag ? `（${fl.ageTag}）` : '') + String(fl.flesh).slice(0, 160)).join('；')}`, 40);
      }
    }
    // 哨点（★TL-5b·§六 埋点带量纪律）：潜龙-消费-大势 **恒打**——近事=N 含 0（空态可见·worldPast 缺省亦打 0）；
    //   ★TL-7 world 侧（D-1）：增 血肉=N（含 0·与势力侧「血肉势力=N」同族带量）；
    //   ★TL-8：增 详述=N（N=进入详述行的事件珠数·含 0·**第 6 段**）；
    //   ★TL-9：增 走势=N（N=进入走势行的骨架条数·含 0·**第 7 段**）——★调平衡值看这一段：
    //     改 `TREND_SELECT` 后 `走势=2` 应始终为 2（三案都取满），真正变的是**取到哪两条**（见回执 §四）。
    //   针名与前六段结构不动（判例㉑ 一针对两面）；不加新针；
    //   截断观测走 append 既有 truncatedSections（section='天下大势'），不在针文重复登记
    try {
      const { probe } = require('../utils/probeLogger');
      probe('潜龙-消费-大势', `源流行=${(wp && (wp.originTag || wp.epochTag)) ? '有' : '无'} 元=${(wp && wp.originTag) || '-'} 会=${(wp && wp.epochTag) || '-'} 近事=${(wp && Array.isArray(wp.recentEvents)) ? wp.recentEvents.length : 0} 血肉=${(wp && Array.isArray(wp.fleshLines)) ? wp.fleshLines.length : 0} 详述=${(wp && Array.isArray(wp.eventFleshLines)) ? wp.eventFleshLines.length : 0} 走势=${(wp && Array.isArray(wp.trendLines)) ? wp.trendLines.length : 0}`);
    } catch (_) { /* 埋点静默 */ }
    if (monthLog && !monthLog.degraded && Array.isArray(monthLog.data) && monthLog.data.length > 0) {
      const worldMonth = monthLog.data[0];
      const rawSummary = (worldMonth && worldMonth.summary) || '';
      const cleanSummary = rawSummary.replace(/^⚡\s*天下大势[：:]\s*/, '').trim();
      if (cleanSummary) {
        append(`[月势] ${cleanSummary}`, 30);
        const factionLine = this._formatFactionSituationLine(worldMonth);
        if (factionLine) {
          append(factionLine, 40);
        }
        try {
          const { probe } = require('../utils/probeLogger');
          probe('S37-月势', `len=${cleanSummary.length} 势力行=${factionLine ? '有' : '无'}`);
        } catch (_) { /* 埋点静默 */ }
      }
    }

    // 1. 近日天地（immediate + recentDays）
    if (immediate?.data?.length > 0 || recentDays?.length > 0) {
      const recentLines = [];
      if (immediate?.data?.length > 0) {
        const first = immediate.data[0];
        recentLines.push(`近日：${first.summary || '天地有变'}`);
      }
      if (recentDays?.length > 0 && recentLines.length < 2) {
        const first = recentDays[0];
        recentLines.push(`${first.spacetime?.month || ''}月${first.spacetime?.day || ''}日：${first.summary || ''}`);
      }
      if (recentLines.length > 0) {
        append(`[近日天地] ${recentLines.join('；')}`, 30);
      }
    }

    // 2. 天象变迁（celestial.history 最近1条）
    if (celestial?.history?.length > 0) {
      const h = celestial.history[0];
      const hex = h.celestial?.composite?.hexagram || '';
      append(`[天象] ${hex ? hex + '，' : ''}${h.summary || '天象异动'}`, 25);
    }

    // 3. 年度大势（trends）
    if (trends && trends.dominantHexagram && trends.dominantHexagram !== '未知') {
      const trendText = `是年${trends.dominantHexagram}为纲${trends.dominantElement ? '，' + trends.dominantElement + '气盛' : ''}`;
      append(`[大势] ${trendText}`, 20);
    }

    // 4. 世界惊变（essence 最高 impact，1条）
    if (essence?.data?.length > 0) {
      const e = essence.data[0];
      append(`[惊变] ${e.summary || '大事未知'}`, 20);
    }

    // ─── TD-20260908-FACTIONREL（S3·势力关系进叙事·独立【势力局势】段·简明·用名非ID）───
    // 数据源：worldContext.factionRel（chronicleQueryEngineV2.queryWorldContext 已附）
    // 定音：势力局势段 = 简明（先看效果，势力多再逐条）+ 独立段（不并入天下大势）+ 细节补充
    // 哨点：S38-势力局势（渲染成功即打点·消费侧）
    const factionRelBlock = this._formatFactionRelBlock(worldContext.factionRel);
    if (factionRelBlock) {
      try {
        const { probe } = require('../utils/probeLogger');
        probe('势力关系-叙事', `段=有 势力数=${Array.isArray(worldContext.factionRel) ? worldContext.factionRel.length : 0}`);
        // TD-FACTIONREL-TL5 消费侧针：源流/近事计数（势力过去态进叙事实证）
        const rel = Array.isArray(worldContext.factionRel) ? worldContext.factionRel : [];
        const nYuan = rel.filter((f) => f?.past?.foundingYear && !f.isRogueCollective).length;
        const nEvt = rel.reduce((a, f) => a + ((f?.past?.events || []).length ? 1 : 0), 0);
        probe('潜龙-消费-叙事', `段=有 势力数=${rel.length} 源流=${nYuan} 近事势力=${nEvt} 血肉势力=${rel.filter((f) => f?.past?.fleshLines?.length).length}`);
      } catch (_) { /* 埋点静默 */ }
    }

    if (parts.length === 0) {
      return factionRelBlock || '';
    }

    const tianshiBlock = `【天下大势】\n${parts.join('\n')}`;
    return factionRelBlock ? `${tianshiBlock}\n\n${factionRelBlock}` : tianshiBlock;
  }

  /**
   * 【势力局势】块组装（TD-20260908-FACTIONREL·S3）
   * 数据源：queryWorldContext.factionRel = [{ _id, name, relationalFlags }]
   * 每条 relationalFlag = { targetFactionId, relationType, strength, constraints[], origin }
   * 规则：用名非ID（targetFactionId→name 映射）；简明 = 单句聚合·跳过 strength；约束（碍于…）保留为括号注
   * 返回：'【势力局势】\n大荒神朝 支配/归属/庇护 合欢宗；落星剑宗 敌对 合欢宗（碍于…）' 或 ''（无数据静默）
   */
  static _formatFactionRelBlock(factionRel) {
    if (!Array.isArray(factionRel) || factionRel.length === 0) return '';
    const nm = {};
    factionRel.forEach((f) => { if (f && f._id) nm[String(f._id)] = f.name; });
    const clauses = [];
    factionRel.forEach((f) => {
      if (!f || !Array.isArray(f.relationalFlags) || f.relationalFlags.length === 0) return;
      const fname = f.name || '';
      f.relationalFlags.forEach((rel) => {
        if (!rel || !rel.relationType) return;
        const tname = nm[String(rel.targetFactionId)] || '（势力已佚）';  // E 批·GAP-7：用名非ID 破口修复——禁 ID 片段兜底
        let clause = `${fname} ${rel.relationType} ${tname}`;
        if (rel.constraints && rel.constraints.length) clause += `（${rel.constraints.join('·')}）`;
        clauses.push(clause);
      });
    });
    if (clauses.length === 0) return '';
    // TD-FACTIONREL-TL5：势力过去态进叙事（简明≤8行）——源流（立宗年+最高框架层）+ 近事（每势力≤2 条）
    const pastLines = [];
    const foundingParts = [];
    const eventParts = [];
    const seenEvents = new Set();   // ★TL5 首验修正：同一事件珠归主/对两侧 ⇒ 跨势力重复进段——渲染层按「文+类」去重
    for (const f of factionRel) {
      const p = f && f.past;
      if (!p) continue;
      if (p.foundingYear && !f.isRogueCollective) {
        foundingParts.push(`${f.name}立宗于大荒历${p.foundingYear}年${p.topAgeTag ? `（${p.topAgeTag}）` : ''}`);
      }
      for (const ev of (p.events || [])) {
        const key = `${ev.summary}|${ev.triggerLabel}`;
        if (seenEvents.has(key)) continue;
        seenEvents.add(key);
        eventParts.push(`${ev.summary}（${ev.triggerLabel}）`);
      }
    }
    if (foundingParts.length) pastLines.push(`势力源流：${foundingParts.join('；')}`);
    // ★TL-7（雷 2026-09-22 定音「甲案先这么用着」）：血脉行——框架珠血肉（flesh·雷手写）进叙事，
    //   照角色侧 F2「真血肉=顶层 flesh」+「有内容进·骨架限量」纪律跨 owner 同构；置源流后近事前
    //   （先讲从哪来·再讲最近如何）；全局 ≤6 条·同文去重（雷的运/世珠常同文）。
    const fleshParts = [];
    // ★RENDER2（TD-20261001-RENDER2·**落点②**·判例 ④-43 比对用原文非渲染串 / ④-41 同批扫同型 / ④-42 反事实打到目标支）：
    //   去重判据取**全文**，**不取渲染串 `fl.flesh`**。
    //   ① 病（改前逐字 = `if (seenFlesh.has(fl.flesh)) continue;`）：`fl.flesh` 是 **digest 已截 120 的串**
    //      （`factionQianlongService.js:225` `flesh: fm.slice(0, 120)`）⇒ 「前 120 字相同、之后不同」的
    //      **两条不同血肉被判成同文** ⇒ **静默丢一条**（P3 夹具实测 `digest 总行=2 / 渲染血脉段数=1`）。
    //   ② ★全文从哪来（"用哪个字段"的判清·**这是本行唯一的坑**）：**不是** `fl._fm` —— 那个内部键已被
    //      落点①在 `factionQianlongService.js:233` **排序后 delete**（`_fm` 不得外泄·A7 钉着）
    //      ⇒ 写 `fl._fm || fl.flesh` 是**永不生效分支**（判例 ⑤-19 假兑现）：判据会静默退回截断串、看着像修了。
    //   ③ 全文的**唯一在途来源 = digest 随每一项下发的原始珠 `bead`**（`:225` `list.push({ bead: b, … })`·
    //      `b.flesh` 即未截全文）；`.trim()` 与 digest 判据 `:224 x._fm === fm` **同口径**（同式 trim）。
    //   ④ `bead` 缺失（如站外夹具只造 `{ ageTag, flesh }`）⇒ 回落 `fl.flesh`：**可达分支**（与改前同行为·非死码）。
    //   ⚠两处"极易被简化回去"的地方，各有一条锚守着（`faction-past-flesh.test.js` A8）：
    //     谁把本行改回 `fl.flesh`（渲染串）⇒ A8 红；谁把 digest 的 `bead: b` 摘掉 ⇒ **同一条 A8 亦红**
    //     （"锚的锚"：守本判据的**原料面**，防它在无人察觉时退化成截断串）。
    const seenFlesh = new Set();
    for (const f of factionRel) {
      for (const fl of ((f && f.past && f.past.fleshLines) || [])) {
        if (!fl || !fl.flesh) continue;
        const fleshFull = String((fl.bead && fl.bead.flesh) || fl.flesh || '').trim();
        if (seenFlesh.has(fleshFull)) continue;
        seenFlesh.add(fleshFull);
        if (fleshParts.length >= 6) break;
        // ★TD-20261228-MAT-FAST-RESTORE（QL-IF-02 小尾巴）：公共血脉行每条带势力名前缀防无头归属混句；
        //   注意去重判据仍为上方 fleshFull 全文（不含前缀）⇒ A8 跨势力真同文去重语义不变。
        fleshParts.push(`${f.name ? `${f.name}·` : ''}${fl.ageTag ? `${fl.ageTag}·` : ''}${String(fl.flesh).slice(0, 120)}`);   // 渲染侧再截（digest 已截·双保险）
      }
      if (fleshParts.length >= 6) break;
    }
    if (fleshParts.length) pastLines.push(`血脉：${fleshParts.join('；')}`);
    if (eventParts.length) pastLines.push(`近事：${eventParts.slice(0, 6).join('；')}`);

    // E 批·GAP-11 言的闸门（雷 2026-09-17 定音 Q2：「闸门在言不在知」——AI 全知不动，未经历不得道出）
    // constraints 括号注是幕后底细：AI 可据以拿捏行为分寸，但玩家未亲历/未被告知前不得直说（三闸门不被 Prompt 旁路）
    return `【势力局势】\n${clauses.join('；')}${pastLines.length ? '\n' + pastLines.join('\n') : ''}\n（括号内情为幕后底细：未经玩家亲历或被告知，不得直接道出，只可化作行为分寸。）`;
  }

  /**
   * [势力] 复合行组装（TD-TREND-W2-20260827·W2-1）
   * 数据源：世界月珠 metadata._dimensions.faction_change
   *   - 单势力: { factionName, changeTypes }；多势力: { factions: [{factionName, changeTypes}] }
   *   - factionSituations: { name: { hexagram, trend, shiftReason } }（TD-FACTION-P3-3 预埋富矿）
   * 规则：trend 中文映射（rising→势起 / stable→守成 / declining→势衰）；>2 势力折叠计数（token 卫生）
   * 返回：'[势力] 落星剑宗·困卦·势衰，合欢宗·离为火·守成' 或 ''（无可用数据——静默跳过不报错）
   * 边界暗卫：只读渲染，零写操作；召回个人记忆面铁律不涉及本函数
   */
  static _formatFactionSituationLine(worldMonth) {
    const dims = worldMonth && worldMonth.metadata && worldMonth.metadata._dimensions;
    const fc = dims && dims.faction_change;
    if (!fc) return '';
    const situations = fc.factionSituations || {};
    const names = [];
    if (fc.factionName) names.push(fc.factionName);
    if (Array.isArray(fc.factions)) {
      for (const f of fc.factions) { if (f && f.factionName) names.push(f.factionName); }
    }
    // 雷实测 2026-08-27 抓获：月级提炼只带 factionSituations（无 factionName/factions 字段）
    // ——势力名兜底取 situations 键集（T4 修复件）
    for (const n of Object.keys(situations)) names.push(n);
    const unique = [...new Set(names)].filter(n => n);
    if (unique.length === 0) return '';
    const TREND_CN = { rising: '势起', stable: '守成', declining: '势衰' };
    const shown = unique.slice(0, 2).map(n => {
      const s = situations[n] || {};
      const hex = s.hexagram || '卦象待定';
      const trend = TREND_CN[s.trend] || '态势未明';
      return `${n}·${hex}·${trend}`;
    });
    let text = shown.join('，');
    if (unique.length > 2) text += `等${unique.length}势力`;
    return `[势力] ${text}`;
  }

  /**
   * 动态 Token 预算分配
   * 根据各维度数据量智能分配
   * @param {Object} context - 六维上下文
   * @param {Number} totalBudget - 总预算
   * @returns {Object} 各视角预算分配
   */
  static _allocateBudgets(context, totalBudget) {
    const hasExperiences = context.experiences?.length > 0;
    const hasEssence = context.essence?.length > 0;
    const hasMonthLog = context.monthLog?.length > 0;
    const hasYearLog = context.yearLog?.length > 0;

    if (!hasExperiences && !hasEssence) {
      return {
        player: Math.floor(totalBudget * 0.50),
        npc: 0,
        scene: Math.floor(totalBudget * 0.30),
        world: Math.floor(totalBudget * 0.20)
      };
    }

    if (!hasMonthLog && !hasYearLog) {
      return {
        player: Math.floor(totalBudget * 0.40),
        npc: Math.floor(totalBudget * 0.35),
        scene: Math.floor(totalBudget * 0.25),
        world: 0
      };
    }

    return {
      player: Math.floor(totalBudget * 0.35),
      npc: Math.floor(totalBudget * 0.30),
      scene: Math.floor(totalBudget * 0.20),
      world: Math.floor(totalBudget * 0.15)
    };
  }

  /**
   * 双视角 Token 预算分配（Task-SCENE-03）
   *
   * 角色视角预算从 100% 压缩到 75%，场景视角预算 25%
   * 如果场景珠子为空，角色视角恢复 100%——不浪费预算
   *
   * @param {Object} characterContext - 角色视角上下文
   * @param {Object} sceneContext - 场景视角上下文
   * @param {Number} totalBudget - 总预算
   * @returns {Object} { character, scene }
   */
  static _allocateBudgetsV2(characterContext, sceneContext, totalBudget) {
    // 基础预算：角色视角
    const charBudgets = this._allocateBudgets(characterContext, totalBudget * 0.75);

    // 场景预算：场景视角（如果 sceneContext 存在且有数据）
    let sceneBudget = 0;
    if (sceneContext &&
        (sceneContext.immediate?.length > 0 ||
         sceneContext.recentDays?.length > 0)) {
      sceneBudget = Math.floor(totalBudget * 0.25);
    }

    return {
      character: charBudgets,
      scene: sceneBudget
    };
  }

  /**
   * 统一多视角 Prompt 组装入口
   * @param {Object} context - 六维上下文
   * @param {Object} options - { npcName, sceneName, totalBudget }
   * @returns {Object} { promptText, tokenCount, sections }
   */
  static async assemble(context, options = {}) {
    const totalBudget = options.totalBudget || this.DEFAULT_TOKEN_BUDGET;

    // Task-2.5：四视角共享预算 = 总预算 - yaoProfile 独占预算
    const perspectiveBudget = Math.max(totalBudget - this.YAO_TOKEN_BUDGET, 200);
    const budgets = this._allocateBudgets(context, perspectiveBudget);

    const sections = {};
    let promptParts = [];
    const truncatedSections = [];

    const playerSection = this.assemblePlayerPerspective(context, options.playerFunnel || null, budgets.player, truncatedSections);
    if (playerSection) {
      sections.player = { text: playerSection, tokenCount: this._estimateTokens(playerSection) };
      promptParts.push(playerSection);
    }

    const npcSection = this.assembleNPCPerspective(context, options.npcName, budgets.npc, truncatedSections);
    if (npcSection) {
      sections.npc = { text: npcSection, tokenCount: this._estimateTokens(npcSection) };
      promptParts.push(npcSection);
    }

    const sceneSection = this.assembleScenePerspective(context, options.sceneName, budgets.scene, truncatedSections);
    if (sceneSection) {
      sections.scene = { text: sceneSection, tokenCount: this._estimateTokens(sceneSection) };
      promptParts.push(sceneSection);
    }

    const worldSection = this.assembleWorldPerspective(context, budgets.world, options.worldContext, truncatedSections);
    if (worldSection) {
      sections.world = { text: worldSection, tokenCount: this._estimateTokens(worldSection) };
      promptParts.push(worldSection);
    }

    // Task-2.5：象数侧写注入（world 视角之后）
    // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    // 技术债标记 TODO-0520-MULTINPC: 多NPC注入当前为单NPC全量注入
    //
    // 现状: 仅支持 context.npcYaoProfile 单对象（主NPC全量）
    // 原因: 群聊/对峙场景的多NPC注入需要对话层支持 npcYaoProfiles 数组传递，
    //       当前 dialogueService 尚未扩展该接口。
    //
    // 后续升级路径:
    //   阶段1（当前）: npcYaoProfile 单对象 — 主NPC全量注入
    //   阶段2（近期）: npcYaoProfiles 数组 — 群聊/对峙场景多NPC精简注入
    //   阶段3（远期）: worldYaoProfiles 数组 — 世界级NPC氛围级注入
    // 责任人: KimiCode
    // 优先级: P2
    // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    // 合并 context 与 options 中的象数字段（调用者可能通过任一途径传入）
    const yaoContext = {
      ...context,
      currentDate: context?.currentDate || options?.currentDate,
      npcYaoProfile: context?.npcYaoProfile || options?.npcYaoProfile,
      // TODO-0520-MULTINPC: 阶段2预留 — npcYaoProfiles / worldYaoProfiles
      npcYaoProfiles: context?.npcYaoProfiles || options?.npcYaoProfiles,
      worldYaoProfiles: context?.worldYaoProfiles || options?.worldYaoProfiles,
      sceneYaoProfile: context?.sceneYaoProfile || options?.sceneYaoProfile,
      queryBead: context?.queryBead || options?.queryBead
    };
    // ★闸④（TD-20260929-RESONANCE · T-1=丙 · 本批补 `await`）：
    //   被调方 `:996` 是 `static async assembleYaoProfile(...)`；此处原漏 `await` ⇒ `yaoProfile` = Promise
    //   ⇒ 下一行 `yaoProfile.yaoText` / `.yaoJson` 双 `undefined` ⇒ 条件恒假
    //   ⇒ **整个【象数侧写】段从不进 Prompt**（不只共振）。
    //   漏网原因：既有测试全部**直调** `assembleYaoProfile` 且自己 `await`，绕过了本行（唯一生产调用点）。
    const yaoProfile = await this.assembleYaoProfile(yaoContext, options);
    if (yaoProfile.yaoText || yaoProfile.yaoJson) {
      const yaoBlock = this._formatYaoProfileBlock(yaoProfile);
      if (yaoBlock) {
        const worldIndex = promptParts.findIndex(p => p.startsWith('【天下大势】'));
        if (worldIndex >= 0) {
          promptParts.splice(worldIndex + 1, 0, yaoBlock);
        } else {
          promptParts.push(yaoBlock);
        }
        sections.yaoProfile = {
          text: yaoBlock,
          tokenCount: yaoProfile.tokenCount
        };
      }
    }

    // Phase D: 玩家观法卦象注入（第4.10象数侧写帧扩展）
    if (context?.observationField) {
      const playerHexagramBudget = budgets.playerHexagram || 80;
      const playerHexagramText = this.assemblePlayerHexagram(context, playerHexagramBudget);
      if (playerHexagramText) {
        promptParts.push(playerHexagramText);
        sections.playerHexagram = {
          text: playerHexagramText,
          tokenCount: this._estimateTokens(playerHexagramText)
        };
      }
    }

    const promptText = promptParts.join('\n\n');
    const tokenCount = this._estimateTokens(promptText);

    return {
      promptText,
      tokenCount,
      sections,
      _meta: {
        totalBudget,
        allocatedBudgets: budgets,
        sectionCount: promptParts.length,
        hasYaoProfile: !!sections.yaoProfile,
        truncatedSections
      }
    };
  }

  // ═══════════════════════════════════════════════════════════
  //  Task-2.5 新增：象数侧写注入壳（assembleYaoProfile + _formatYaoProfileBlock）
  // ═══════════════════════════════════════════════════════════

  /**
   * 组装象数侧写（yaoProfile）
   * @param {Object} context - 六维上下文
   * @param {Object} options - { format, includeDailyHexagram, includeResonance }
   * @returns {Object} { yaoText, yaoJson, tokenCount }
   */
  static async assembleYaoProfile(context, options = {}) {
    if (!context || typeof context !== 'object') {
      return { yaoText: '', yaoJson: null, tokenCount: 0 };
    }

    const format = ['json', 'text', 'both'].includes(options.format) ? options.format : 'both';
    const includeDaily = options.includeDailyHexagram !== false;
    const includeResonance = options.includeResonance === true;

    const yaoJson = {};
    const textParts = [];

    // ── ① 日卦 ──
    if (includeDaily && context.currentDate) {
      try {
        const daily = celestialEngine.deriveDailyHexagram(context.currentDate);
        if (daily && daily.hexagramName) {
          yaoJson.dailyHexagram = {
            name: daily.hexagramName,
            trigrams: daily.trigramPair,
            element: daily.element,
            qiField: daily.qiField
          };
          if (format !== 'json') {
            const upperSym = daily.trigramPair?.upper?.symbol || '';
            const lowerSym = daily.trigramPair?.lower?.symbol || '';
            textParts.push(`今日卦象：${daily.hexagramName}（${upperSym}${lowerSym}），${daily.element}气当令`);
            if (daily.qiField?.description) {
              textParts.push(`天象意象：${daily.qiField.description}`);
            }
          }
        }
      } catch (e) {
        Logger.warn('[PromptAssembler] deriveDailyHexagram 失败:', e.message);
        if (format !== 'json') {
          textParts.push('[时空卦象暂不可用]');
        }
      }
    }

    // ── ② NPC 象数侧写（主NPC全量）──
    // TODO-0520-MULTINPC: 阶段2预留 — 此处应扩展为支持 context.npcYaoProfiles 数组
    //   主NPC: 全量结构（hexagram/yaoArray/hostLine/guestLine/wuxing/nayia）
    //   配角: 精简结构（characterId/name/hexagram/hostLine/relationToPlayer）
    //   当前仅实现主NPC单对象注入
    if (context.npcYaoProfile) {
      const npc = this._normalizeNpcYaoProfile(context.npcYaoProfile);
      if (npc) {
        yaoJson.npcYaoProfile = {
          characterId: npc.characterId || '',
          hexagram: npc.hexagram,
          symbol: npc.symbol,
          yaoArray: npc.yaoArray,
          yaoOffsets: npc.yaoOffsets,
          hostLine: npc.hostLine,
          guestLine: npc.guestLine,
          wuxing: npc.wuxing,
          nayia: npc.nayia
        };
        if (format !== 'json') {
          textParts.push(this._formatNpcYaoText(npc));
        }
      }
    }

    // ── ③ 场景象数侧写 ──
    if (context.sceneYaoProfile) {
      const scene = context.sceneYaoProfile;
      yaoJson.sceneYaoProfile = {
        sceneId: scene.sceneId || '',
        hexagram: scene.hexagram || '',
        symbol: scene.symbol || '',
        auraSignature: scene.auraSignature || {}
      };
      if (format !== 'json' && scene.hexagram) {
        textParts.push(`场景卦象：${scene.hexagram}${scene.symbol ? '（' + scene.symbol + '）' : ''}`);
      }
    }

    // ── ④ 共振召回 ──
    if (includeResonance && context.queryBead?.yaoProfile?.hexagram) {
      try {
        // ★闸①（TD-20260929-RESONANCE · T-1=丙 · 本批改回真形状）：
        //   `chronicleQueryEngineV2.js:3499` 的唯一导出 = **类本身**（默认导出），
        //   `xiangResonance` 是**直挂其上的函数**（`:3497` `ChronicleQueryEngineV2.xiangResonance = require('./xiangResonance')`；
        //   函数真身 `xiangResonance.js:410` / 导出 `:622`）⇒ 真模块**无命名导出** `ChronicleQueryEngineV2`。
        //   原写法 `const { ChronicleQueryEngineV2 } = require('./chronicleQueryEngineV2')` 恒得 `undefined`
        //   ⇒ 下一行方法调用必 TypeError ⇒ 被 `:1134` 只 `Logger.warn` 静默吞掉（整块休眠）。
        //   ★此处直接取**权威函数本体**（不是新造第二套召回）；引擎侧 `ChronicleQueryEngineV2.xiangResonance`
        //     仍是生产唯一入口（`:3497` 挂载），两者同一真身。
        //   ★反事实：改回对类解构 ⇒ 本支必红（锚 A-0/D-0）。
        //   ★纪律：mock 必须供给**真模块形状** `{ xiangResonance }`，不得供给不存在的键（判例 ④-39）。
        const xiangResonance = require('./xiangResonance');
        const resonanceResult = await xiangResonance({
          gameId: context.gameId,
          saveId: context.saveId,
          queryBead: context.queryBead,
          options: {
            maxResults: 3,
            minScore: 0.3,
            layers: ['sameHexagram', 'generating', 'yaoPosition', 'complementary'],
            timeDecay: true,
            excludeBeadId: context.queryBead._id
          }
        });

        if (resonanceResult?.beads?.length > 0) {
          // 二次查询补全珠子摘要/时空信息
          // BUG-2026-0720: 延迟 require 以斩断 promptAssembler ↔ dialoguePromptBuilder ↔ character.js 循环依赖
          const mongoose = require('mongoose');
          const { ChronicleV2 } = require('../models');
          const beadIds = resonanceResult.beads.map(id => {
            try { return mongoose.Types.ObjectId(id); } catch (e) { return id; }
          });
          const beadDocs = await ChronicleV2.find({ _id: { $in: beadIds } })
            .select('summary spacetime createdAt yaoProfile')
            .lean();

          // 按 xiangResonance 返回的顺序排列，并附评分
          const scoreMap = new Map();
          if (resonanceResult.resonanceScores) {
            for (const rs of resonanceResult.resonanceScores) {
              scoreMap.set(rs.beadId, rs.totalScore);
            }
          }

          yaoJson.resonanceBeads = resonanceResult.beads
            .map(beadId => {
              const doc = beadDocs.find(d => {
                const idStr = d._id?.toString?.() || d._id;
                return idStr === beadId;
              });
              if (!doc) return null;
              return {
                beadId: doc._id,
                hexagram: doc.yaoProfile?.hexagram,
                summary: doc.summary,
                spacetime: doc.spacetime,
                createdAt: doc.createdAt,
                score: scoreMap.get(beadId) || 0
              };
            })
            .filter(Boolean);

          if (format !== 'json' && yaoJson.resonanceBeads.length > 0) {
            textParts.push(this._formatResonanceBlock(yaoJson.resonanceBeads));
          }
        }
      } catch (e) {
        Logger.warn('[PromptAssembler] 共振召回失败:', e.message);
      }
    }

    // ── 组装输出 ──
    const yaoText = textParts.join('\n');
    const hasJson = format !== 'text' && Object.keys(yaoJson).length > 0;
    const rawJson = hasJson ? yaoJson : null;

    // Token 估算
    let tokenCount = this._estimateTokens(yaoText);
    if (rawJson) {
      tokenCount += this._estimateTokens(JSON.stringify(rawJson));
    }

    // 截断：超过预算时按场景优先级丢弃
    if (tokenCount > this.YAO_TOKEN_BUDGET) {
      const sceneType = options.sceneType || context?.sceneType || 'DEFAULT';
      return this._truncateYaoProfile({ yaoText, yaoJson: rawJson, tokenCount }, format, sceneType);
    }

    return { yaoText, yaoJson: rawJson, tokenCount };
  }

  /**
   * 规范化 NPC yaoProfile（降级补全缺失字段）
   * @private
   */
  static _normalizeNpcYaoProfile(raw) {
    if (!raw || !raw.hexagram) return null;

    let hostLine = raw.hostLine;
    let guestLine = raw.guestLine;
    let yaoArray = raw.yaoArray;
    let symbol = raw.symbol;

    // 缺失 hostLine/guestLine/yaoArray 时降级调用 nayiaEngine
    if (hostLine === undefined || guestLine === undefined || !yaoArray || !symbol) {
      try {
        const derived = nayiaEngine.deriveHexagram(raw.hexagram);
        if (derived) {
          hostLine = hostLine ?? derived.hostLine;
          guestLine = guestLine ?? derived.guestLine;
          yaoArray = yaoArray ?? derived.lines.map(l => l.value);
          if (!symbol && derived.trigrams) {
            const upperSym = derived.trigrams.upper?.symbol || '';
            const lowerSym = derived.trigrams.lower?.symbol || '';
            symbol = upperSym + lowerSym;
          }
        }
      } catch (e) {
        Logger.warn('[PromptAssembler] nayiaEngine 降级补全失败:', e.message);
      }
    }

    return {
      characterId: raw.characterId || '',
      hexagram: raw.hexagram,
      symbol: symbol || '',
      yaoArray: yaoArray || [0, 0, 0, 0, 0, 0],
      yaoOffsets: raw.yaoOffsets || [],
      hostLine: hostLine ?? -1,
      guestLine: guestLine ?? -1,
      wuxing: raw.wuxing || { baseElement: '', palaceElement: '', lines: [] },
      nayia: raw.nayia || { mapId: '', lines: [] }
    };
  }

  /**
   * 格式化 NPC 象数侧写为自然语言
   * @private
   */
  static _formatNpcYaoText(npc) {
    const parts = [];
    parts.push(`命卦：${npc.hexagram}${npc.symbol ? '（' + npc.symbol + '）' : ''}`);

    if (npc.hostLine >= 0) {
      const hostName = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'][npc.hostLine] || '';
      parts.push(`世爻（主位）：${hostName}`);
    }
    if (npc.guestLine >= 0) {
      const guestName = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'][npc.guestLine] || '';
      parts.push(`应爻（客位）：${guestName}`);
    }

    // I1 canonical：卦宫五行只认 palaceElement（旧 baseElement=legacy upper/空，不是卦宫）。
    const palaceElement = npc.wuxing?.palaceElement || xiangshuField.palaceElementOf(npc.hexagram);
    if (palaceElement) {
      parts.push(`卦宫五行：${palaceElement}`);
    }

    if (npc.nayia?.lines && npc.nayia.lines.length > 0) {
      const liuqinSummary = npc.nayia.lines
        .map(l => l.relationType)
        .filter(Boolean)
        .join('、');
      if (liuqinSummary) {
        parts.push(`六亲分布：${liuqinSummary}`);
      }
    }

    if (npc.yaoOffsets && npc.yaoOffsets.length > 0) {
      const offsetNames = npc.yaoOffsets.map(i => ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'][i]).filter(Boolean);
      parts.push(`动爻：${offsetNames.join('、')}`);
    }

    return parts.join('；');
  }

  /**
   * 格式化共振召回结果为自然语言
   * @private
   */
  static _formatResonanceBlock(resonanceBeads) {
    if (!resonanceBeads || resonanceBeads.length === 0) return '';

    const lines = [];
    lines.push('【象数共振·历史呼应】');

    for (const bead of resonanceBeads) {
      const timeLabel = this._formatSpacetimeLabel(bead.spacetime, 'hour');
      const scoreLabel = bead.score ? `（共鸣度 ${Math.round(bead.score * 100)}%）` : '';
      const hexagramLabel = bead.hexagram ? `「${bead.hexagram}」` : '';
      const summary = bead.summary || '（无摘要）';
      lines.push(`- ${timeLabel} ${hexagramLabel}${scoreLabel}：${summary}`);
    }

    return lines.join('\n');
  }

  /**
   * 截断 yaoProfile（按优先级丢弃低价值字段）
   * @private
   */
  static _truncateYaoProfile(yaoProfile, format, sceneType = 'DEFAULT') {
    // 场景优先级矩阵（P1-9 已实现）
    //   战斗(COMBAT):   五行旺衰 → 主NPC世爻 → 日卦
    //   情感(ROMANCE):  六亲关系 → 主NPC世应 → 场景卦象
    //   探索(EXPLORE):  场景卦象 → 日辰天象 → 五行旺衰
    //   悬疑(MYSTERY):  动爻变卦 → 日卦 → 场景卦象
    //   日常(DAILY):    日辰天象 → 主NPC卦名 → 场景卦象
    //   默认(DEFAULT):  日卦 → NPC → 场景
    const { yaoText, yaoJson } = yaoProfile;

    const strategy = this._getTruncationStrategy(sceneType);
    // ★B 案（T-5b）：删键决策要"先预演、后落手" ⇒ 本变量须可重新赋值（原为 const）
    let truncatedJson = yaoJson ? { ...yaoJson } : null;

    // 按策略精简 JSON 字段
    if (truncatedJson?.sceneYaoProfile) {
      truncatedJson.sceneYaoProfile = strategy.keepSceneAura
        ? { ...truncatedJson.sceneYaoProfile }
        : {
            hexagram: truncatedJson.sceneYaoProfile.hexagram,
            symbol: truncatedJson.sceneYaoProfile.symbol
          };
    }

    if (truncatedJson?.npcYaoProfile?.nayia) {
      const nayia = truncatedJson.npcYaoProfile.nayia;
      truncatedJson.npcYaoProfile.nayia = strategy.keepNpcNayia
        ? { ...nayia }
        : (nayia.lines ? { mapId: nayia.mapId } : { mapId: nayia.mapId });
    }

    if (truncatedJson?.dailyHexagram?.qiField) {
      const qf = truncatedJson.dailyHexagram.qiField;
      truncatedJson.dailyHexagram.qiField = strategy.keepDailyQiField
        ? { ...qf }
        : { dominant: qf.dominant };
    }

    // ── ★T-5（TD-20260929-RESONANCE · 负责人定音「补」）：把 resonanceBeads 纳入预算闸 ──
    //   原实现只精简 sceneYaoProfile / npcYaoProfile.nayia / dailyHexagram.qiField 三处
    //   （U-4 现场：删了这三处、**独留 `resonanceBeads`**）⇒ 共振段整块**绕过** `YAO_TOKEN_BUDGET`
    //   ⇒「预算闸」名实不符（判例 ③-7 同族）⇒ 负责人定音 **T-5＝补**。
    //   ★语义（"排在最后一级"的正确读法，依据见下）：
    //     `_getTruncationStrategy().textPriority` 的三档 = 本梯子**已有**的保留优先序
    //     （DEFAULT/COMBAT/DAILY = `['daily','npc','scene']`，其余场景亦只是次序不同）；
    //     `resonanceBeads` **不在任何 priority 名单内** ⇒ 它是**最末一级**。
    //     ⇒ "最后一级才删" = **还有别的内容在名单内时，先删共振**（不是反过来）；
    //       只有"共振是本块仅存内容"（名单内三档全缺）时才**留**它。
    //     ★前一手写成了 `if (!<旧名 keepResonance>) delete …` ⇒ 语义反了（把"名单内有内容"当成"要保护共振"），
    //       ★★该旧名**本身即反向命名**（`true` = 删）：P2 收尾已改名 `hasHigherPriorityTier`，见下方命名注。
    //       且 `else` 支读 `tokenCount` 时撞上本函数尾部的声明（TDZ ⇒ `ReferenceError`）⇒ 删除路径**两扇门都关死**。
    //       （★原注写的是绝对行号 `:1379`；P2b 批改动后该行号已漂移 ⇒ 改为不带行号的指称，防下一位读者照旧号找空。）
    //   ★删除量级（P2 实测·真分词）：3 颗共振 = +364 tokens；而**未接共振**的本块自身已是
    //     573 tokens > 预留 120（`sceneYaoProfile.sceneId` / `dailyHexagram` 等不在本梯子可控面内）
    //     ⇒ 单删共振**无法**把本块压回 120；本处的作用是"**把共振从预算外拉回预算内被削的范围**"，
    //     不是"保证本块 ≤ 120"（后者本函数从来做不到，③-7：不许超发声明）。
    //   ★文本同步重建：删 JSON 键的同时文本必须同生同灭（见下方 `format !== 'json'` 支），
    //     否则出现"JSON 说删了、文本还留着"的两处各说一套。
    //   ★★T-5b（TD-20260929-RESONANCE · 例 B **预算口径 · B 案** · 2026-09-29 负责人定音
    //      「先修『预算不可达』这件事本身」）：把"删键"的**执行条件**再收紧一条 —— **删了真能达标才删**。
    //      ★**方向未改**（负责人定）：共振仍在预算闸内、仍是**末级**；本处只让它在"删了也没用"时**不动手**。
    //      病：本段预留 120（`:34`）在现役形状下**不可达**——非共振残余本就 319（三档全在；只剩 npc 也 264）
    //          ⇒ 删掉共振**压不回预算** ⇒ 现形态下"删"**零收益**，只剩副作用：
    //          最终 Prompt 净增 = 0 ⇒ **共振等于没接通**，而 2 次 `find` + 命中珠 `accessStats` 回写的代价照付。
    //      修：删前用**既有** `_estimateTokens` **预演**"删后的块"
    //          （预演与最终重建走**同一段** `rebuildText`/`measureBlock`；不许另写一套近似算法）：
    //            · 删后 ≤ 预算 ⇒ **按既有优先序照删**（既有梯子一字未动）；
    //            · 删后仍 > 预算 ⇒ **不删 + 响亮记录**（`Logger.warn` 明写"超预算 N / 预算 M / 已尝试的梯级"，不许静默）。
    //      ★**副作用（有意且是 B 案的目的）**：此形态下**共振得以留在 Prompt 里**。
    //      ★**回退**：把下面 `const deletable` 一行的 `probeTokens <= this.YAO_TOKEN_BUDGET ||` 删掉即可（一行级）。
    //      ★**边界**：删不删**不改变**"本函数从来不能保证本块 ≤ 120"这一事实（③-7：不许超发声明）；
    //        修后该段仍会**超预算**（只是不再"白删"），超预算量由 `Logger.warn` 逐轮报出。
    // 按策略优先级重新生成自然语言
    //   ★抽成本函数内部的重建器：T-5b 的"删后预演"与最终重建**必须同一段逻辑**
    //     （同一语义不得两处各写一套 —— 否则"预演"与"落手"会各自漂移）。
    const rebuildText = (json) => {
      if (format === 'json') return yaoText;
      const parts = [];
      for (const p of strategy.textPriority) {
        if (p === 'daily' && json?.dailyHexagram) {
          parts.push(`今日卦象：${json.dailyHexagram.name}`);
        }
        if (p === 'npc' && json?.npcYaoProfile) {
          const npc = json.npcYaoProfile;
          parts.push(`命卦：${npc.hexagram}`);
          if (strategy.keepNpcHostLine && npc.hostLine >= 0) {
            parts.push(`世爻：${['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'][npc.hostLine]}`);
          }
        }
        if (p === 'scene' && json?.sceneYaoProfile?.hexagram) {
          parts.push(`场景卦象：${json.sceneYaoProfile.hexagram}`);
        }
      }
      // ★共振文本随 JSON 键同生同灭（原 `_formatResonanceBlock` 的产物不再无条件保留）
      if (json?.resonanceBeads?.length > 0) {
        const resonanceText = this._formatResonanceBlock(json.resonanceBeads);
        if (resonanceText) parts.push(resonanceText);
      }
      return parts.join('；');
    };
    // 块读数（**沿用既有口径**：文本 + JSON 两段各估一次；与 P2b **改前**的 `:1384-1387` 逐字等价）
    const measureBlock = (text, json) =>
      this._estimateTokens(text) + (json ? this._estimateTokens(JSON.stringify(json)) : 0);

    let truncatedText = rebuildText(truncatedJson);
    let tokenCount = measureBlock(truncatedText, truncatedJson);

    if (truncatedJson && truncatedJson.resonanceBeads) {
      //   ★★变量命名（P2 收尾·2026-09-29·防"名字与语义相反"的坑）：
      //     本标记**为 true 时恰恰是"共振让位"**。原实现叫 `keepResonance`（`true` = 删）——
      //     **名字与它表达的语义正好相反**，正是下一位读者把方向再改反的直接诱因（前一手即由此改反，判例 ③-7 同族）。
      //     ⇒ 自解释命名 **`hasHigherPriorityTier`**（"'本梯子还有更高档的内容'——有 ⇒ 共振让位"），
      //       名字直接说出**为什么让位**，读代码不必再反推。
      //     ★纪律：改名**只改名字与注释，未改方向**；若将来要改方向，请改此命名+断言，别只翻 if。
      //     ★★P0 追认补注（2026-09-29）：★本标识符只表达「梯子内还有更高档」，**是否真删由 `deletable` 判**
      //       （**别把它当删除开关**）—— 本批（B 案）之后，它**已不是删除的唯一判据**。
      let hasHigherPriorityTier = false;   // 名单内三档是否仍有内容在（= 本梯子还有可保留的更高档内容；★非删除开关，真删看 `deletable`）
      for (const c of strategy.textPriority) {
        if (c === 'daily' && truncatedJson.dailyHexagram) hasHigherPriorityTier = true;
        if (c === 'npc' && truncatedJson.npcYaoProfile) hasHigherPriorityTier = true;
        if (c === 'scene' && truncatedJson.sceneYaoProfile?.hexagram) hasHigherPriorityTier = true;
      }
      if (hasHigherPriorityTier) {   // true ⇒ 共振让位（末级先削）；**是否真删**见下（T-5b）
        const beadsCount = Array.isArray(truncatedJson.resonanceBeads) ? truncatedJson.resonanceBeads.length : 0;
        // ★预演：把共振摘掉，用既有 `_estimateTokens` **真算一遍"删后的块"**（这一步不落手）
        const probeJson = { ...truncatedJson };
        delete probeJson.resonanceBeads;
        const probeText = rebuildText(probeJson);
        const probeTokens = measureBlock(probeText, probeJson);
        // ★★B 案新增的**那一条**：删了真能达标才动手。
        //   （`beadsCount === 0` = 空数组纯清理：删它省 0 token，但留着是 `[]` 垃圾键，违 C-1「不吐垃圾」⇒ 一并删）
        const deletable = probeTokens <= this.YAO_TOKEN_BUDGET || beadsCount === 0;
        if (deletable) {
          truncatedJson = probeJson;
          truncatedText = probeText;
          tokenCount = probeTokens;
        } else {
          // ★响亮记录（★不许静默）：明写"超预算 N tokens / 预算 M / 已尝试的梯级"
          Logger.warn(
            '[PromptAssembler] 象数侧写段超预算 · 删共振亦不达标 ⇒ 保留共振（不删）：' +
            `超预算 ${probeTokens - this.YAO_TOKEN_BUDGET} tokens / 预算 ${this.YAO_TOKEN_BUDGET} tokens` +
            ` / 删后 ${probeTokens} tokens / 进闸前 ${tokenCount} tokens` +
            ` / 已尝试的梯级 [resonanceBeads（末级）] · 名单内梯级 ${strategy.textPriority.join('>')}（本函数只精简、不删）` +
            ` / 场景 ${sceneType}`
          );
        }
      }
      // else：共振是本块仅存内容 ⇒ 留（"最后一级"＝无可删时才轮到它）
    }

    return { yaoText: truncatedText, yaoJson: truncatedJson, tokenCount };
  }

  /**
   * 获取场景类型对应的截断策略
   * @private
   */
  static _getTruncationStrategy(sceneType) {
    const strategies = {
      COMBAT: {
        keepDailyQiField: true,
        keepNpcHostLine: true,
        keepNpcNayia: false,
        keepSceneAura: false,
        textPriority: ['daily', 'npc', 'scene']
      },
      ROMANCE: {
        keepDailyQiField: false,
        keepNpcHostLine: true,
        keepNpcNayia: true,
        keepSceneAura: false,
        textPriority: ['npc', 'scene', 'daily']
      },
      EXPLORE: {
        keepDailyQiField: false,
        keepNpcHostLine: false,
        keepNpcNayia: false,
        keepSceneAura: true,
        textPriority: ['scene', 'daily', 'npc']
      },
      MYSTERY: {
        keepDailyQiField: false,
        keepNpcHostLine: false,
        keepNpcNayia: true,
        keepSceneAura: false,
        textPriority: ['npc', 'daily', 'scene']
      },
      DAILY: {
        keepDailyQiField: true,
        keepNpcHostLine: false,
        keepNpcNayia: false,
        keepSceneAura: false,
        textPriority: ['daily', 'npc', 'scene']
      },
      DEFAULT: {
        keepDailyQiField: false,
        keepNpcHostLine: false,
        keepNpcNayia: false,
        keepSceneAura: false,
        textPriority: ['daily', 'npc', 'scene']
      }
    };
    return strategies[sceneType] || strategies.DEFAULT;
  }

  /**
   * 格式化 yaoProfile 为 Prompt 文本块
   * @param {Object} yaoProfile - assembleYaoProfile 返回值
   * @returns {String}
   */
  static _formatYaoProfileBlock(yaoProfile) {
    if (!yaoProfile) return '';
    const { yaoText, yaoJson } = yaoProfile;

    const hasText = yaoText && yaoText.trim();
    const hasJson = yaoJson && Object.keys(yaoJson).length > 0;

    if (!hasText && !hasJson) return '';

    const parts = [];

    if (hasText) {
      parts.push(`【象数侧写 · 当前时空】\n${yaoText}`);
    }

    if (hasJson) {
      parts.push(`【象数侧写 · 结构化数据】\n\`\`\`json\n${JSON.stringify(yaoJson, null, 2)}\n\`\`\``);
    }

    return parts.join('\n\n');
  }

  /**
   * 估算 Token 数量
   * 粗略估算：1 token ≈ 2 字符
   * @param {String} text
   * @returns {Number}
   */
  // ═══════════════════════════════════════════════════════════
  //  Phase D 新增：玩家观法卦象 Prompt 组装
  // ═══════════════════════════════════════════════════════════

  /**
   * 组装玩家观法卦象 Prompt 段落（4.10 象数侧写帧扩展）
   *
   * 内容：玩家先天/后天观法 + 当前场域叠加结果
   * @param {Object} context - 包含 observationField 的上下文
   * @param {Number} tokenBudget - Token预算（默认80）
   * @returns {String} Prompt 文本
   */
  static assemblePlayerHexagram(context, tokenBudget = 200) {
    const { observationField } = context;
    if (!observationField) return '';

    const { playerHexagram, sceneField, npcField } = observationField;
    if (!playerHexagram?.name) return '';

    const parts = [];

    // GW-021（2026-08-19 雷定音）：玩家卦象/六爻/观法标签用自定义角色名（如「荒逆的观法」），
    // 无角色名时退化为「求道者」（AI 可理解的代称）——避免「你的 xx」在多人叙事中混淆归属
    const playerName = (context.playerName && String(context.playerName).trim()) || '求道者';

    // ① 玩家观法总述（~30 tokens）
    parts.push(`【${playerName}的观法】${playerHexagram.name}（${playerHexagram.symbol || ''}）`);

    // ② 六爻相核（~120 tokens，玩家角色固有属性）
    const sixYao = playerHexagram.sixYao;
    if (Array.isArray(sixYao) && sixYao.length > 0) {
      const yaoNames = ['初', '二', '三', '四', '五', '上'];
      const yaoLines = sixYao.slice(0, 6).map((yao, i) => {
        const name = yaoNames[i] || `${i + 1}`;
        const segments = [
          yao.bodyCoordinate,
          yao.lifeStage,
          yao.physicalDetail,
          yao.spatialEvent,
          yao.systemXin,
          yao.systemXing
        ].filter(s => s && String(s).trim());
        return `${name}：${segments.join('·')}`;
      });
      parts.push(`【${playerName}·六爻相核】\n${yaoLines.join('\n')}`);
    }

    // ③ 场景场域（~35 tokens）
    if (sceneField?.atmosphere) {
      parts.push(`【此刻场域】${sceneField.atmosphere}`);
    }

    // ④ 缘相干涉（~35 tokens，仅当npcField存在时）
    if (npcField?.interaction) {
      parts.push(`【缘相】${npcField.interaction}`);
      if (npcField.dialogueBias) {
        parts.push(npcField.dialogueBias);
      }
    }

    const content = parts.join('\n');
    // 【截断登记 P2-20260729】六爻相核段截断已完全移除（QMZ-20260730-013，雷定音 2026-07-30）
    // 原为 _truncateToTokenBudget(content, 80)——玩家六爻 spatialEvent 被腰斩为「被妖...」
    // 且无 truncatedSections 留痕（实测 mem_1785420880385_6054 由 HEALTH-3 哨点定）。
    // 玩家固有属性 token 占比小，完整透出；tokenBudget 参数保留以兼容调用签名。
    return content;
  }

  /**
   * 估算 Token 数量（优先使用 gpt-tokenizer，回退到启发式）
   * @param {String} text
   * @returns {Number}
   */
  static _estimateTokens(text) {
    if (!text) return 0;

    // 精确模式（gpt-tokenizer 可用时）
    if (gptTokenizer) {
      try {
        return gptTokenizer.encode(String(text)).length;
      } catch (e) {
        Logger.warn('[PromptAssembler] gpt-tokenizer 编码失败，回退到启发式:', e.message);
      }
    }

    // 启发式回退（P1-8 现有逻辑）
    const chineseChars = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
    const otherChars = text.length - chineseChars;
    return Math.ceil(chineseChars / 1.5 + otherChars / 4);
  }

  /**
   * 组装指定视角的 Prompt
   * @param {String} perspective - player|npc|scene|world
   * @param {Object} context - 六维上下文
   * @param {Object} options - { npcName, sceneName, tokenBudget }
   * @returns {String}
   */
  static assembleSinglePerspective(perspective, context, options = {}) {
    switch (perspective) {
      case 'player':
        return this.assemblePlayerPerspective(context, options.tokenBudget || 150);
      case 'npc':
        return this.assembleNPCPerspective(context, options.npcName, options.tokenBudget || 150);
      case 'scene':
        return this.assembleScenePerspective(context, options.sceneName, options.tokenBudget || 100);
      case 'world':
        return this.assembleWorldPerspective(context, options.tokenBudget || 80);
      default:
        return '';
    }
  }

  /**
   * 组装应物视角 Prompt 段落
   * 内容：先天卦象、六态推进、归属变迁、最近映照
   *
   * ★★TD-20261109-YINGWU-FLESH-B2（雷 2026-11-09 定音·A 案）：**对象侧 `congenital.sixYao`
   *   （物之六段叙事）不注入本段**——应物志段已由 `[象]`+`[来历]`+`[之名]` 三层锚承担；
   *   六爻是「物命时间轴」，只作**作者面/存档面**（编辑器六象 tab 可读、观测台/档案可查）。
   *   ⇒ 本函数**只**读 `objectInfo` 的 `name/hexagram/element` 三键（调用方亦只传三键），
   *     任何人往这里加 `sixYao` 都会破 A3 锚（`backend/tests/flesh-b2-sixyao-anchor.test.js`）。
   *   留痕：令 `docs/世录/施工令/TD-20261109-YINGWU-FLESH-B2…` §二；草稿 `DRAFT-…批一` §一 Q1。
   *   若日后改判要进：**只进一行** `[六段]`（取六爻六个短句·≤60 字·排在 `[之名]` 后），须另批。
   *
   * @param {Object} objectContext - 应物六维上下文（queryObjectContext 返回值）
   * @param {Object} objectInfo - 应物基本信息 { objectId, name, hexagram, element }
   * @param {Number} tokenBudget - Token 预算（默认 120）
   * @returns {String} Prompt 文本
   */
  static assembleObjectPerspective(objectContext, objectInfo, tokenBudget = 120) {
    if (!objectContext || !objectInfo) return '';

    const { immediate, recentDays, essence, ownership, stateTransitions } = objectContext;
    const entries = [];
    const maxEntries = 3;

    // ① 先天定象 + 六态 + 归属（始终注入，作为应物的"自我认知"）
    const auraParts = [];
    if (objectInfo.hexagram) auraParts.push(`${objectInfo.name}，本铸卦为${objectInfo.hexagram}`);
    if (objectInfo.element) auraParts.push(`五行属${objectInfo.element}`);
    if (stateTransitions?.current) {
      const stateNames = { 1: '源', 2: '缘', 3: '用', 4: '转', 5: '名', 6: '归' };
      auraParts.push(`当前六态：${stateNames[stateTransitions.current] || '未知'}(${stateTransitions.current}/6)`);
    }
    if (ownership?.current?.ownerName) {
      auraParts.push(`归属：${ownership.current.ownerName}`);
    }
    if (auraParts.length > 0) {
      entries.push(`[象] ${auraParts.join('，')}`);
    }

    // ② 最近映照（immediate）
    if (immediate?.data?.length > 0) {
      for (const bead of immediate.data.slice(0, 2)) {
        const timeLabel = this._formatSpacetimeLabel(bead.spacetime, bead.layerType);
        const marker = bead._ownershipChangeMarker ? '[缘变] ' : '';
        const emptyMarker = bead.metadata?._emptyBead ? '[静默] ' : '';
        entries.push(`- ${marker}${emptyMarker}${timeLabel}：${bead.summary || ''}`);
      }
    }

    // ③ 近日摘要（recentDays）
    if (recentDays?.data?.length > 0 && entries.length < maxEntries) {
      for (const bead of recentDays.data.slice(0, maxEntries - entries.length)) {
        if (entries.length >= maxEntries) break;
        const prefix = bead._degraded ? '[日摘要·降级] ' : '[日摘要] ';
        entries.push(`- ${prefix}${this._formatBeadSummary(bead)}`);
      }
    }

    // ④ 核心映照（essence）—— 态变 + 归属变更 + 高情感
    if (essence?.data?.length > 0 && entries.length < maxEntries) {
      for (const bead of essence.data.slice(0, maxEntries - entries.length)) {
        if (entries.length >= maxEntries) break;
        const stateTrans = bead.reflection?.stateTransition;
        const transLabel = stateTrans ? `[态变·${stateTrans.from}→${stateTrans.to}] ` : '';
        const ownerLabel = bead.metadata?._ownershipChange ? '[缘变] ' : '';
        entries.push(`- ${transLabel}${ownerLabel}${this._formatBeadSummary(bead)}`);
      }
    }

    if (entries.length === 0) {
      return '';
    }

    const content = entries.join('\n');
    const truncatedContent = this._truncateToTokenBudget(content, tokenBudget - 10);

    return `【${objectInfo.name || '此物'}的默然之象】\n${truncatedContent}`;
  }
}

module.exports = PromptAssembler;
