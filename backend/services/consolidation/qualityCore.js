/**
 * B·质量评估与元数据基建
 * ─────────────────────────────────────────────────────────────
 * 凝练引擎拆分件（DEEPDIVE-20260827-CENGINESPLIT 案A·批次 S5）
 * 源出：backend/services/consolidationEngine.js 第 700~1017 行（基线 662c9f79（W1 后体检版·3373 行））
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
   * 从珠子数组推导 spacetime（取最新）
   * @private
   */
  _deriveSpacetimeFromBeads(beads) {
    if (!beads || beads.length === 0) return {};
    const sorted = [...beads].sort((a, b) => {
      const ta = a.spacetime || {};
      const tb = b.spacetime || {};
      const va = (ta.year || 0) * 1000000 + (ta.month || 0) * 10000 + (ta.day || 0) * 100 + (ta.hour || 0);
      const vb = (tb.year || 0) * 1000000 + (tb.month || 0) * 10000 + (tb.day || 0) * 100 + (tb.hour || 0);
      return vb - va;
    });
    return sorted[0].spacetime || {};
  },
  /**
   * 检测场域变化（Task-SCENE-01 新增）
   * 对比首尾珠子的 auraSignature，检测各维度的变化
   *
   * @param {Array} beads - 源珠子数组
   * @returns {Array} 变化列表 [{ dimension, from, to }]
   */
  _detectAuraChanges(beads) {
    const signatures = beads.map(b => b.auraField?.auraSignature).filter(Boolean);
    if (signatures.length < 2) return [];

    const changes = [];
    const dimensions = ['temperature', 'space', 'danger', 'light', 'sound', 'touch'];
    const first = signatures[0];
    const last = signatures[signatures.length - 1];

    for (const dim of dimensions) {
      if (first[dim] && last[dim] && first[dim] !== last[dim]) {
        changes.push({ dimension: dim, from: first[dim], to: last[dim] });
      }
    }
    return changes;
  },
  /**
   * DEBT-15 C层：凝练产物定稿（定音 2026-07-28：闸门标记化）
   * 质量评价针对 AI 产物（直采或 salvage 抢救品）。
   * 关键决策：评分不足时**保留 AI 摘要**并标记 metadata.qualityGate='low'，
   * 不再替换为源文本拼接——源文本拼接信息量增量为零，低分 AI 摘要仍优于它；
   * 兜底只在 AI 彻底失败（拒绝/复述/无 key）时出现。
   * 哲学：珠子体系最怕数据缺失而非质量下降，宁存次品，不丢珠子。
   * @returns {{ summary, source, salvaged, qualityScore, qualityGate }}
   */
  _finalizeCondense(condenseResult, sourceBeads, layerLabel) {
    const meta = condenseResult?.meta || {};
    const summary = condenseResult?.text || '';
    let source; let qualityScore = null; let qualityGate = null;
    if (meta.fellBack) {
      this._recordCondenseOutcome('fallback', null, layerLabel);
      source = 'fallback';
    } else {
      qualityScore = this._evaluateSummaryQuality(summary, sourceBeads);
      const low = qualityScore < 0.6;
      if (low) Logger.warn('[ConsolidationEngine] ' + layerLabel + '凝练质量偏低: ' + qualityScore.toFixed(2) + '，保留 AI 摘要并标记 qualityGate=low（闸门标记化，不再替换）');
      const category = low ? 'low' : (meta.salvaged ? 'salvaged' : 'ai');
      this._recordCondenseOutcome(category, qualityScore, layerLabel);
      source = 'ai'; qualityGate = low ? 'low' : 'pass';
    }
    // 2026-08-25 哨点补强（雷：哨点不完备致需逐行查根因）：summary 产出针带长度+质量+截断告警
    try {
      const { probe } = require('../../utils/probeLogger');
      const len = summary.trim().length;
      const short = len < 60 ? ' SHORT(截断嫌疑)' : '';
      probe('凝练-产出', '层=' + layerLabel + ' len=' + len + ' 质量=' + (qualityScore != null ? qualityScore.toFixed(2) : 'n/a') + ' source=' + source + short);
    } catch (_) { /* 埋点静默 */ }
    return { summary, source, salvaged: !!meta.salvaged, qualityScore, qualityGate };
  },
  /**
   * DEBT-15：凝练产物 metadata 标记（salvaged / qualityGate）
   */
  _condenseMetadata(finalized) {
    const m = {};
    if (finalized.salvaged) m.salvaged = true;
    if (finalized.qualityGate === 'low') m.qualityGate = 'low';
    return Object.keys(m).length ? m : undefined;
  },
  /**
   * DEBT-15 D层：凝练结果四分类计数（AI直采/salvage抢救/低分保留/真兜底）——
   * 「大量凝练失败退回兜底」从此有数，不再无声劣化。
   * 阈值 0.6 的合理性先以此处评分分布观察数据再定（不预设）。
   */
  _recordCondenseOutcome(category, qualityScore, layerLabel) {
    this._condenseStats = this._condenseStats || { ai: 0, salvaged: 0, low: 0, fallback: 0 };
    this._condenseStats[category] = (this._condenseStats[category] || 0) + 1;
    const label = category === 'ai' ? 'AI直采' : category === 'salvaged' ? 'salvage抢救' : category === 'low' ? '低分保留' : '真兜底';
    const q = qualityScore != null ? ` | 质量 ${qualityScore.toFixed(2)}` : '';
    Logger.info(`[凝练质量] ${layerLabel}凝练 → ${label}${q} | 累计 直采${this._condenseStats.ai}/抢救${this._condenseStats.salvaged}/低留${this._condenseStats.low}/兜底${this._condenseStats.fallback}`);
  },
  /**
   * v3.0 新增：评估凝练摘要质量
   * @param {String} summary - AI 生成的摘要
   * @param {Array} sourceBeads - 源珠子数组
   * @returns {Number} 质量分数 0~1
   */
  _evaluateSummaryQuality(summary, sourceBeads) {
    if (!summary || !sourceBeads || sourceBeads.length === 0) return 0;

    // === 0. 列表模式降档（DEBT-15 定音：一票否决改为降档）===
    // B层 salvage 已抢救大部分列表输出；此处为兜底安全网——
    // 仍呈列表形态的摘要不再归零，封顶 0.5（保留语义，标记质量存疑）
    const isListMode = /^\s*(\d+[.、)）]|[-•*·]\s)/m.test(summary);
    if (isListMode) {
      Logger.warn('[ConsolidationEngine] 检测到列表形态残留，质量封顶 0.5（降档）');
    }

    const totalSourceLength = sourceBeads.reduce((sum, b) => sum + (b.summary || b.flesh || '').length, 0);
    const summaryLength = summary.length;

    // 1. 长度合规 (0.20)：摘要长度应在源珠子总长度 5%~20% 之间
    const lengthRatio = totalSourceLength > 0 ? summaryLength / totalSourceLength : 0;
    let lengthScore = 0;
    if (lengthRatio >= 0.05 && lengthRatio <= 0.20) {
      lengthScore = 1.0;
    } else if (lengthRatio < 0.05) {
      lengthScore = Math.max(0, lengthRatio / 0.05);
    } else {
      lengthScore = Math.max(0, 1 - (lengthRatio - 0.20) / 0.30);
    }

    // 2. 关键词保留 (0.25)：源珠子高频词在摘要中的覆盖率
    const wordFreq = new Map();
    for (const bead of sourceBeads) {
      const text = bead.summary || bead.flesh || '';
      const words = text.match(/[\u4e00-\u9fa5]{2,}/g) || [];
      for (const w of words) {
        wordFreq.set(w, (wordFreq.get(w) || 0) + 1);
      }
    }
    const keywords = [];
    for (const [word, freq] of wordFreq) {
      if (freq >= 2) keywords.push(word);
    }
    let keywordScore = 1.0;
    if (keywords.length > 0) {
      const matched = keywords.filter(kw => summary.includes(kw)).length;
      keywordScore = matched / keywords.length;
    }

    // 3. 结构完整 (0.25)：检查是否包含"谁-做了什么-在什么情境下"的简化三要素
    const hasSubject = /[我你他她它我们你们他们她们吾汝君卿伊其彼此]/.test(summary);
    const hasVerb = /[说做看去来走吃睡想感觉知道成为有在]/.test(summary);
    const hasContext = /[于在到从往向当随着因为所以虽然但是而]/.test(summary) || /[\u4e00-\u9fa5]{2,}[年月日时辰地点处]/g.test(summary);
    const structureScore = (hasSubject ? 0.35 : 0) + (hasVerb ? 0.35 : 0) + (hasContext ? 0.30 : 0);

    // 4. 压缩比检测 (0.30)：摘要长度应 < 源文本总长的 50%
    const compressionRatio = totalSourceLength > 0 ? summaryLength / totalSourceLength : 1;
    let compressionScore = 0;
    // NOTE: 人道决策 2026-05-25 — 阈值 0.50（原方案 0.30 过严）
    if (compressionRatio <= 0.50) {
      compressionScore = 1.0;
    } else if (compressionRatio <= 0.70) {
      compressionScore = 0.5;
    } else {
      compressionScore = 0;  // 压缩比过高 = 未凝缩
    }

    // DEBT-15 量规自适应（定音 2026-07-28）：维度按数据形态动态参与
    // - 源总长 < 200 字：长度/压缩比维度不参与——短源凝练本就该比源丰富，
    //   强制「摘要必须短于源一半」会系统性误杀好摘要（3421-1-3 实证：结构满分仍被拉低到 0.25）
    // - 关键词集合 < 3 个：关键词维度不参与——防「与玩家对话」式伪关键词一票否决
    // 参与维度权重归一化
    const dims = [{ name: '结构', score: structureScore, weight: 0.25 }];
    const lengthDimsActive = totalSourceLength >= 200;
    if (lengthDimsActive) {
      dims.push({ name: '长度', score: lengthScore, weight: 0.20 });
      dims.push({ name: '压缩比', score: compressionScore, weight: 0.30 });
    }
    const keywordDimsActive = keywords.length >= 3;
    if (keywordDimsActive) {
      dims.push({ name: '关键词', score: keywordScore, weight: 0.25 });
    }
    const totalWeight = dims.reduce((s, d) => s + d.weight, 0) || 1;
    const score = dims.reduce((s, d) => s + d.score * d.weight, 0) / totalWeight;
    const skipNotes = [
      lengthDimsActive ? null : '长度/压缩比跳过(短源)',
      keywordDimsActive ? null : '关键词跳过(<3个)'
    ].filter(Boolean);
    Logger.debug(`[ConsolidationEngine] 质量评分: ${score.toFixed(2)} (${dims.map(d => `${d.name}=${d.score.toFixed(2)}`).join(', ')}${skipNotes.length ? ' | ' + skipNotes.join('，') : ''})`);
    // DEBT-15：列表形态残留 → 降档封顶 0.5（不归零）
    if (isListMode) {
      return Math.max(0, Math.min(0.5, score));
    }
    return Math.max(0, Math.min(1, score));
  },
  /**
   * 聚合 auraSignature（取众数）
   */
  _aggregateAuraSignature(beads) {
    const signatures = beads.map(b => b.auraField?.auraSignature).filter(Boolean);
    if (signatures.length === 0) return {};

    const dimensions = ['temperature', 'space', 'danger', 'light', 'sound', 'touch'];
    const result = {};

    for (const dim of dimensions) {
      const values = signatures.map(s => s[dim]).filter(Boolean);
      if (values.length === 0) continue;
      // 取众数
      const counts = {};
      for (const v of values) counts[v] = (counts[v] || 0) + 1;
      result[dim] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
    }

    return result;
  },
  /**
   * 收集共振节点（去重合并）
   */
  _collectResonanceNodes(beads) {
    const nodes = new Set();
    for (const bead of beads) {
      const beadNodes = bead.auraField?.resonanceField?.resonanceNodes;
      if (Array.isArray(beadNodes)) {
        for (const n of beadNodes) nodes.add(n);
      }
    }
    return Array.from(nodes);
  },
  /**
   * 计算平均场强
   */
  _calculateAverageFieldStrength(beads) {
    const strengths = beads
      .map(b => b.auraField?.resonanceField?.fieldStrength)
      .filter(s => typeof s === 'number');
    if (strengths.length === 0) return 0.5;
    return strengths.reduce((a, b) => a + b, 0) / strengths.length;
  },
  // ═══════════════════════════════════════════════════════════
  //  Task-2.1 新增：象态聚合（_aggregateYaoProfile + _aggregateBeadManifest）
  // ═══════════════════════════════════════════════════════════

  /**
   * 聚合 yaoProfile（象态聚合核心）
   * Task-1.4: 统一委托给 YaoProfileBuilder.fromBeads
   * @param {Array} beads - 源珠子数组
   * @param {Number} targetLayer - 目标层级 (2=日, 3=月, 4=年)
   * @returns {Object|undefined|null} yaoProfile 对象
   */
  _aggregateYaoProfile(beads, targetLayer, perCharacter = null) {
    // 7.1 高层级预留（世/运/会/元）
    if (targetLayer >= 5) return null;
    const yaoProfile = YaoProfileBuilder.fromBeads(beads, targetLayer);

    // 修正：凝练层默认 contextHint='generic'，按源珠子 ownerType 推断正确值
    if (yaoProfile && yaoProfile.contextHint === 'generic' && beads && beads.length > 0) {
      const ownerType = beads[0].ownerType || 'generic';
      const hintMap = {
        player: 'character',
        character: 'character',
        scene: 'scene',
        object: 'object',
        world: 'world',
        faction: 'faction'
      };
      yaoProfile.contextHint = hintMap[ownerType] || 'generic';
    }

    // TD-P1B 工序 P1B-3：角色视角 hexagramShift 作为 narrativeArc 补充材料
    if (yaoProfile && perCharacter) {
      const shifts = Object.values(perCharacter)
        .map(p => p?.hexagramShift)
        .filter(s => s && s.trim());
      if (shifts.length) {
        yaoProfile.narrativeArc = [yaoProfile.narrativeArc, ...shifts].filter(Boolean).join('；');
      }
    }

    return yaoProfile;
  },
  /**
   * 日凝练 summary 清洗（QMZ-20260731-001 F1-2）
   * 保守规则——只移除明确污染模式，不误伤合法叙事：
   *   1. 元话语行（"用户要求""我应该""我需要""所以，"等开头）
   *   2. 【】段落标记行（如【dialogue】xxx）
   *   3. 独立 ◆ 角色块行
   * 存量数据不回溯清洗，只清洗新生成。
   */
  _sanitizeCondensationSummary(raw) {
    if (!raw || typeof raw !== 'string') return raw || '';
    let s = raw.trim();
    // 1. 元话语行
    s = s.replace(/^(用户要求|我应该|我需要|我们将|所以，|不过，|但是，|首先，|接下来，)[^\n]*\n?/gm, '');
    // 2. 【】段落标记行
    s = s.replace(/^【[^】]+】[^\n]*\n?/gm, '');
    // 3. 独立 ◆ 角色块行
    s = s.replace(/^◆\s*[^\n]*\n?/gm, '');
    // 4. 折叠多余空行
    s = s.replace(/\n{3,}/g, '\n\n').trim();
    if (s !== raw.trim()) {
      Logger.info('[Consolidation] 日凝练 summary 已清洗污染内容（元话语/段落标记/角色块）');
    }
    return s;
  },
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

  __meta: { domain: 'B·质量评估与元数据基建', source: 'consolidationEngine.js#700~1017', baseline: '662c9f79（W1 后体检版·3373 行）', batch: 'S5', methods: 11 }
};
