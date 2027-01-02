const axios = require('axios');
const Logger = require('../utils/logger');
const config = require('../config');
const { assertExternalAIAllowed } = require('../utils/testExternalAiGuard');
// ★TD-20261126-TOLDSPEAKER（F-46）：【可被告知的人】候选与写口解析**同源构建**（纯函数·零 DB）
const { buildToldCandidates } = require('./toldSpeakerResolver');

// 十二时辰名（游戏内时间：hour 为 0-11 时辰索引，非 24 小时制）
// ★★2026-09-21 收编（边界暗卫 B8）：原为**又一份硬编码十二时辰名** ⇒ 改为引用**唯一来源**
//   （`utils/hour-name.js` 自陈「唯一来源」）。保留本地标识符 ⇒ **零调用点改动**（`:427`）。
const HOUR_NAMES = require('../utils/hour-name').HOUR_NAMES;

/**
 * ★★`AI_BOOST_TOKENS` —— **「推理耗尽 / 截断」重试时的预算提升值**（**唯一来源** · 2026-09-24 收成一处）。
 *
 * ── 为什么要有这个常量（而不是各写一份字面量）────────────────────────────────
 *   雷的原则逐字：「**不能写一个硬截断，还写在代码里，太难找到原因**」。
 *   此前本值有**两处独立字面量**：`dialogueService.aiTruncationRetry`（截断重试）与
 *   `modelProvider` 的"推理耗尽重试"（本文件下方）⇒ **同值不同源**：改一处不改另一处时，
 *   日志里只剩"某个分支还是老数"，正是雷说的"找不到原因"。
 * ── 为什么是 50000（不是 4000）──────────────────────────────────────────────
 *   雷 2026-08-12 定音「不吝惜 token」后由**实测**推上来：4000 不足（`QMZ-20260812-002`·17:03 复证），
 *   deepseek-v4-pro 导演编排推理量极大 ⇒ 一次放到 50000，**不随用户 `maxTokens` 波动**。
 * ── ★改哪里：**改这一个常量**（单点）。改了要留意成本/延迟（`INV-20260923-AITRUNC §八④` 未压测）。
 */
const AI_BOOST_TOKENS = 50000;

/**
 * D-2 A（2026-12-17）：把封珠时已经写在共享珠 metadata 里的「去留 / 邀约判定」
 * 投影成凝练 prompt 的只读事实行。
 *
 * - 只读，不新增写入、不改 C-2/P5JUDGE D2/V-22；
 * - 任选键缺失 ⇒ 返回空数组（调用方 prompt 逐字不变）；
 * - 不落台词原文（P5JUDGE D2 红线），只用已落库的 stay.reason / inviteDecision 枚举。
 */
function buildDialogueCloseOutcomeLines(metadata) {
  if (!metadata || typeof metadata !== 'object') return [];
  const lines = [];
  const stay = (metadata.stay && typeof metadata.stay === 'object') ? metadata.stay : null;
  if (stay) {
    const decision = stay.stay === true ? '留下' : (stay.stay === false ? '离开' : '');
    const reason = (typeof stay.reason === 'string') ? stay.reason.trim() : '';
    if (decision) lines.push(`[对话闭珠·去留] ${decision}${reason ? `：${reason}` : ''}`);
    else if (reason) lines.push(`[对话闭珠·去留] ${reason}`);
  }
  const inviteDecision = metadata.inviteDecision;
  if (inviteDecision === 'decline') lines.push('[对话闭珠·邀约判定] 拒绝（decline）');
  else if (inviteDecision === 'counter') lines.push('[对话闭珠·邀约判定] 反问/改口（counter）');
  return lines;
}

/**
 * TD-YB7（PLAN-20261229-YB7-CHEN-YAO）：辰凝判爻六爻义理与当前状态坐标纯函数
 * 红线：不传或空输入 ⇒ 返回空串 ⇒ prompt 逐字节等于改前；不套先天方向口诀、不强制触爻、不新增 JSON 字段。
 */
const _YAO_CN_NAMES = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'];

function _sixYaoPositionIndex(pos, fallbackIdx) {
  if (typeof pos === 'string') {
    const t = pos.trim();
    if (t.startsWith('初')) return 0;
    if (t.startsWith('上')) return 5;
    const m = t.match(/^[九六]([二三四五])$/);
    if (m) return { '二': 1, '三': 2, '四': 3, '五': 4 }[m[1]];
  }
  return fallbackIdx;
}

function _readYaoKeyed(obj, key) {
  if (!obj) return undefined;
  if (typeof obj.get === 'function') return obj.get(key);
  return obj[key];
}

function _cleanYaoText(v, maxLen = null) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return maxLen && s.length > maxLen ? s.slice(0, maxLen) : s;
}

/** 定性倾向档位词（规则写死可单测；不带小数数值防血条化） */
function yaoDriftTierLabel(rawV, sideStr) {
  const isNum = typeof rawV === 'number' && Number.isFinite(rawV);
  if (!isNum) {
    if (sideStr === '阳') return '阳侧偏开';
    if (sideStr === '阴') return '阴侧守闭';
    return '居中未定';
  }
  const v = Math.min(1, Math.max(0, rawV));
  if (v <= 0.05) return '已至极阴端点';
  if (v <= 0.2) return '阴侧守闭·偏深';
  if (v < 0.5) return '阴侧偏闭';
  if (Math.abs(v - 0.5) < 1e-9) return '居中临界';
  if (v < 0.8) return '阳侧偏开';
  if (v < 0.95) return '阳侧偏开·偏深';
  return '已至极阳端点';
}

function _buildYaoStateContextBlocks(ctx) {
  const empty = { systemBlock: '', userBlock: '' };
  if (!ctx || typeof ctx !== 'object') return empty;
  const HoutianStateEngine = require('./houtianStateEngine');
  const hexName = _cleanYaoText(ctx.hexagramName, 30);
  let congLines = null;
  try { congLines = HoutianStateEngine.congenitalLines(hexName); } catch (_) { congLines = null; }

  const bl = Array.isArray(ctx.baselineLines) && ctx.baselineLines.length === 6
    && ctx.baselineLines.every(x => x === '阴' || x === '阳') ? ctx.baselineLines : null;
  let curHexName = '';
  if (bl) {
    try { curHexName = HoutianStateEngine.nameFromLines(bl) || ''; } catch (_) { curHexName = ''; }
  }

  // 按爻位索引映射 sixYao（优先按 position 中文序数对齐，缺省按数组顺序兜底）
  const yaoByIdx = new Array(6).fill(null);
  const sixArr = Array.isArray(ctx.sixYao) ? ctx.sixYao : [];
  sixArr.forEach((y, i) => {
    if (!y || typeof y !== 'object') return;
    const idx = _sixYaoPositionIndex(y.position, i);
    if (idx >= 0 && idx <= 5 && !yaoByIdx[idx]) yaoByIdx[idx] = y;
  });

  const linesOut = [];
  for (let i = 0; i < 6; i++) {
    const y = yaoByIdx[i] || {};
    const origName = _cleanYaoText(y.position, 12);
    const body = _cleanYaoText(y.bodyCoordinate, 20);
    const phy = _cleanYaoText(y.physicalDetail, 160);
    const xin = _cleanYaoText(y.systemXin, 60);
    const side = bl ? bl[i] : (congLines ? (congLines[i] === 1 ? '阳' : '阴') : '未明');
    const rawV = _readYaoKeyed(ctx.yaoDrift, String(i));
    const tier = yaoDriftTierLabel(typeof rawV === 'number' ? rawV : undefined, side);
    const mani = _cleanYaoText(_readYaoKeyed(ctx.manifestations, String(i)), 80);

    const headTitle = `${i}（${_YAO_CN_NAMES[i]}${origName && origName !== _YAO_CN_NAMES[i] ? ' · ' + origName : ''}${body ? '，' + body : ''}）`;
    const anchorParts = [];
    if (phy) anchorParts.push(`形相「${phy}」`);
    if (xin) anchorParts.push(`心相「${xin}」`);
    const anchorLine = anchorParts.length ? `  先天锚：${anchorParts.join('｜')}` : '  先天锚：（卡内未填义理文本）';
    const curLine = `  当前：基线${side} ｜ 倾向「${tier}」${mani ? `｜ 显影「${mani}」` : ''}`;
    linesOut.push(`${headTitle}：\n${anchorLine}\n${curLine}`);
  }

  // 若六爻完全无义理文本且无有效当前基线 → 视为空坐标，不插块
  const hasAnyAnchor = yaoByIdx.some(y => y && (_cleanYaoText(y.physicalDetail) || _cleanYaoText(y.systemXin)));
  if (!hasAnyAnchor && !bl) return empty;

  const userBlock = `\n\n【六爻命盘坐标】（仅供判定 yaoPosition 定位参照，不是已裁定的结论，勿复述进 summary）\n先天本命卦：${hexName || '未知'} ｜ 当前基线卦：${bl ? (curHexName || '未反查到（基线已偏移或未明）') : '未提供有效当前基线（按先天基线参照）'}\n` + linesOut.join('\n');
  const systemBlock = `\n\n【命爻坐标参照说明】（本辰附【六爻命盘坐标】时适用）\n- user 末尾的【六爻命盘坐标】列出她六根爻在先天定命书中的位置、形相与心相锚，以及当前基线与显影状态，供你判断这次经历真正碰到的是她哪一爻的根处。\n- 每爻行首都标有阿拉伯数字索引（0～5），你填的 yaoPosition 只能是该行首的 0～5 阿拉伯数字整数，不要自造「中爻」等位置叫法。\n- 坐标里的当前倾向与显影是她此刻所在的位置，不是不许动的理由——被推到极处后的回动、反弹、破界同样合法；touched 仍默认 false，一次仍最多一根爻，driftDirection 仍由你按 rationale 判，不查先天、不套固定口诀。\n- 方向数值含义对齐：driftDirection 填 "yang" 表示该爻偏移值往 1（极阳）增大，填 "yin" 表示往 0（极阴）回减。若某爻已标「已至极阳端点/偏深」，而你判断这段经历带来的是回松、卸下紧绷、沉淀或回归中线（如极阳处的松沉），结构上应判回动方向 "yin"（往中线回减），不要把中文的「松/舒展」一律当成 "yang" 往满值外推；反之已至极阴端点的回暖松动对应 "yang"。但若你判断它确实是继续向外推进深化，仍可照旧填原方向——只有你真正判断为回松回归时才填回动方向，不是见满必退。\n- 坐标块只是帮你定位的地图，不要把身体部位名或状态词条硬塞进 summary 凑字，summary 照旧凝她记住的经历与感受。`;
  return { systemBlock, userBlock };
}

/**
 * ModelProvider 凝练模型抽象层
 * 支持三种模式：
 * - cloud: 云端 API（硅基流动 / DeepSeek / 其他）
 * - hybrid: 混合模式（云端优先，失败时本地兜底）
 * - local: 本地模型（预留，待实现）
 *
 * 职责：封装模型调用细节，提供统一接口
 */
class ModelProvider {
  constructor() {
    this.provider = process.env.CONDENSE_PROVIDER || 'cloud';
    this.cloudApiUrl = process.env.CLOUD_API_URL || process.env.API_URL || 'https://api.siliconflow.cn/v1/chat/completions';
    this.cloudApiKey = process.env.CLOUD_API_KEY || process.env.API_KEY;
    this.cloudModel = process.env.CLOUD_MODEL || process.env.MODEL || 'Pro/deepseek-ai/DeepSeek-V3.2';

    Logger.info(`[ModelProvider] 初始化完成，模式: ${this.provider}`);
  }

  /**
   * 统一凝练调用
   * @param {string} prompt - 凝练提示
   * @param {Object} options - 选项
   * @param {Object} options.aiConfig - 外部传入的 AI 配置（优先使用），{ apiKey, apiUrl, model }
   */
  async condense(prompt, options = {}) {
    const { text } = await this.condenseEx(prompt, options);
    return text;
  }

  /**
   * 凝练（携带元信息）——DEBT-15：返回 { text, meta }
   * meta: { salvaged, fellBack, refusal, echo, noKey }
   * 供调用方区分「AI 直采 / salvage 抢救 / 真兜底」，做质量评价与可观测统计。
   * 哲学（雷定音 2026-07-28）：珠子体系最怕数据缺失而非质量下降——
   * 质量可持续调优，数据一断全链皆断。
   */
  async condenseEx(prompt, options = {}) {
    assertExternalAIAllowed('modelProvider.condenseEx');
    switch (this.provider) {
      case 'local':
        return this._callLocal(prompt, options);
      case 'hybrid':
        return this._callHybrid(prompt, options);
      case 'cloud':
      default:
        return this._callCloud(prompt, options);
    }
  }

  /**
   * 云端调用
   * @param {Object} options.aiConfig - 外部传入的 AI 配置（优先使用）
   */
  async _callCloud(prompt, options = {}) {
    assertExternalAIAllowed('modelProvider._callCloud');
    // ★★P-12（2026-12-12 雷定音）：**usage 观测探针**（只读响应，不改请求体）。
    //   由来：12-11「三月凝练追溯」要判"无事日是否还凝"，但 modelProvider 不记 usage
    //   ⇒ 只能按字符估（22 prompt / 72,962 字 ≈ 5.5万–7.5万 token，估不准）。
    //   用途：持续观察各链（凝练/对话/移动…）真实 token 成本 —— 后续世界自转的节律与
    //   "无事日降频"都要靠这个读数，不许再靠估算。
    //   ★纪律：只读 `response.data.usage`；拿不到就静默（不同 provider 未必返回）；失败绝不影响主链。
    const _usageT0 = Date.now();
    const _usageChain = String(options.chain || options.chainName || 'unknown');
    // ★TD-AITRUNC-P2（2026-09-23 · INV-20260923-AITRUNC §四）：`512` 是**兜底值**，只在调用方
    //   未显式传 `maxTokens` 时生效。**已知被它坑过的调用点**：核心链场景凝练（`coreChain._condenseSpatial`）
    //   原本没传 ⇒ 场景凝练只有 512 预算 ⇒ 凝练产物被截断（本批已补传 5000/180s）。
    //   ★纪律：**新调用点必须显式传 maxTokens**，别靠这个兜底——512 对"凝练摘要"这个量级明显偏小。
    //   ★为什么不干脆把兜底调大：兜底值一旦调大，就会**掩盖"调用方忘了传"**这个真问题（症状变隐蔽）。
    //   改兜底值前，先确认所有调用点都已显式传参（`grep -rn "condenseEx(" backend/`）。
    const { temperature = options.temperature ?? 0.3, maxTokens = options.maxTokens ?? 512 } = options;

    // 优先使用外部传入的 AI 配置（用户预设）
    const aiConfig = options.aiConfig || {};
    const apiKey = aiConfig.apiKey || this.cloudApiKey;
    let apiUrl = aiConfig.apiUrl || this.cloudApiUrl;
    const model = aiConfig.model || this.cloudModel;

    // URL 智能拼接（2026-08-24 雷实测「测试成功但实际 404」钓出）：
    // 用户 settings 填 https://api.deepseek.com/v1（无 /chat/completions）——测试接口有智能拼接（:240-246）
    // 而 _callCloud 此前直接 post apiUrl → 裸端点 404（模型名其实有效——实测 deepseek-v4-flash 200）。
    // 对齐测试接口逻辑：不含 /chat/completions 就拼；完整 URL 不重复拼。
    apiUrl = String(apiUrl || '').replace(/\/$/, '');
    if (!apiUrl.includes('/chat/completions')) {
      apiUrl = apiUrl.endsWith('/v1') ? apiUrl + '/chat/completions' : apiUrl + '/v1/chat/completions';
    }

    if (!apiKey) {
      Logger.warn('[ModelProvider] 云端 API Key 未配置，返回默认摘要');
      return { text: this._fallbackSummary(prompt), meta: { fellBack: true, noKey: true } };
    }

    try {
      // 支持结构化 prompt（system/user 分离）或纯字符串 prompt
      let messages;
      let promptForValidation = prompt;
      if (prompt && typeof prompt === 'object' && prompt.system) {
        messages = [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user }
        ];
        promptForValidation = prompt.user; // 校验时只使用 user 内容
      } else {
        // 兼容旧格式：纯字符串 prompt
        messages = [{ role: 'user', content: prompt }];
      }

      const requestBody = {
        model: model,
        messages: messages,
        temperature: 0.2,  // 降低随机性，避免指令复述
        max_tokens: maxTokens
      };

      // QMZ-20260813-007：思维链官方参数直通（与 dialogueService.callAIAPI 同构）——
      // 凝练/独白链路同样要显式传 reasoning_effort/thinking，避免 DeepSeek 默认 high
      // 把 reasoning_content 当正文（QMZ-20260813-001 CoT 泄漏同源根因）。
      const cot = aiConfig.chainOfThought;
      if (cot) {
        if (cot.enabled) {
          requestBody.thinking = { type: 'enabled' };
          if (cot.effort === 'max' || cot.effort === 'high') {
            requestBody.reasoning_effort = cot.effort;
          }
        } else {
          requestBody.thinking = { type: 'disabled' };
        }
      }
      
      // 如果启用 jsonMode，强制返回 JSON（OpenAI / DeepSeek 兼容）
      if (options.jsonMode) {
        requestBody.response_format = { type: 'json_object' };
      }
      
      // QMZ-20260813-001（2026-08-13 雷定音）：凝练/独白链路推理耗尽重试——
      // deepseek-v4-pro 思维链模型 content="" + reasoning_content 非空 = max_tokens 预算
      // 被思维链耗尽，content 未开始生成即截断。此时 reasoning_content 是模型的思考过程
      // （CoT），不是凝练产物，绝不能当正文返回（封珠#6 轩辕霓裳辰珠记忆被 CoT 污染即此根因）。
      // 对齐 dialogueService.callAIAPI 主链路：提升 max_tokens 重试 1 次；重试仍空才落证据 throw。
      let reasoningBoosted = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await axios.post(
          apiUrl,
          requestBody,
          {
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${apiKey}`
            },
            timeout: options.timeout ?? 60000   // 2026-07-30：支持按调用方定制——独白链路 180s（QMZ-20260730-015 陆苍雪 60s 准时 abort）
          }
        );

        Logger.debug('[ModelProvider] 响应结构:', JSON.stringify(Object.keys(response.data || {})));
        const choice = response.data?.choices?.[0];
        const message = choice?.message;

        if (!message?.content?.trim()) {
          const rawMessage = message || {};
          const hasReasoning = typeof rawMessage.reasoning_content === 'string'
            && rawMessage.reasoning_content.trim().length > 0;
          // E4-安全拦截识别（2026-08-26，对齐 dialogueService.callAIAPI）：content 空 + finish_reason='stop' =
          // 平台内容安全层拦截输出（推理可通过、生成被置空）——重试无用，不重试直接报错（错误类型独立标记）。
          if (choice?.finish_reason === 'stop') {
            const safetyErr = new Error('内容被内容安全策略拦截（AI 已拒绝生成该内容——触及平台内容安全边界）');
            safetyErr.code = 'AI_SAFETY_BLOCKED';
            require('../utils/aiCallErrorLog').logAiCallError({
              source: 'ModelProvider.cloudCall.safetyBlocked',
              error: safetyErr,
              extra: {
                httpStatus: response.status,
                choicesLen: response.data?.choices?.length ?? 0,
                finishReason: choice?.finish_reason ?? null,
                messageKeys: rawMessage ? Object.keys(rawMessage) : [],
                reasoningBoosted,
                hasReasoning,
                bodySnippet: JSON.stringify(response.data).substring(0, 500)
              }
            });
            try {
              const { probe } = require('../utils/probeLogger');
              probe('AI-安全拦截', '模块=modelProvider finish=stop content空 reasoning=' + (hasReasoning ? '有(推理通过·输出被拦)' : '无') + '→安全边界提示');
            } catch (_) { /* 埋点静默 */ }
            throw safetyErr;
          }
          // 推理耗尽重试：content 空 + reasoning_content 非空 = 预算被思维链耗尽。
          // 只提升一次（reasoningBoosted 保证），attempt-- 抵消 for 更新确保 50000 调用真正发生。
          if (hasReasoning && !reasoningBoosted) {
            reasoningBoosted = true;
            // ★唯一来源：`AI_BOOST_TOKENS`（本文件顶部·与 `dialogueService` 的截断重试**同一个数**）
            const boosted = AI_BOOST_TOKENS;
            Logger.warn(`[ModelProvider] 凝练推理耗尽（reasoning_content 占满预算，maxTokens=${maxTokens}，finish_reason=${choice?.finish_reason}），提升 max_tokens 至 ${boosted} 重试`);
            requestBody.max_tokens = boosted;
            attempt--;
            continue;
          }
          // 证据落盘（QMZ-20260813-003）：此前 throw 的 Error 不带 response 详情，
          // logAiCallError 只能记 httpStatus=null/responseSnippet=null，无法诊断「HTTP 200 但 content 空」。
          require('../utils/aiCallErrorLog').logAiCallError({
            source: hasReasoning
              ? 'ModelProvider.cloudCall.reasoningExhausted'
              : 'ModelProvider.cloudCall.emptyContent',
            error: new Error('Invalid API response invalid（content 为空）'),
            extra: {
              httpStatus: response.status,
              choicesLen: response.data?.choices?.length ?? 0,
              finishReason: choice?.finish_reason ?? null,
              messageKeys: rawMessage ? Object.keys(rawMessage) : [],
              reasoningBoosted,
              bodySnippet: JSON.stringify(response.data).substring(0, 500)
            }
          });
          Logger.warn('[ModelProvider] 响应异常:', JSON.stringify(response.data).substring(0, 300));
          throw new Error('Invalid API response invalid');
        }

        // content 非空：校验 AI 返回内容——排除常见的 AI 错误提示、指令复述；列表模式 salvage 抢救（DEBT-15）
        const validated = this._validateCondenseResult(message.content.trim(), promptForValidation);
        if (validated.meta.fellBack) {
          Logger.warn('[ModelProvider] AI 返回内容异常，使用兜底摘要');
        } else if (validated.meta.salvaged) {
          Logger.info('[ModelProvider] 云端凝练成功（列表输出已 salvage 抢救）');
        } else {
          Logger.debug('[ModelProvider] 云端凝练成功');
        }

        // ★P-12：usage 观测（拿不到就静默；失败不影响主链）
        try {
          const u = response.data?.usage || null;
          const ms = Date.now() - _usageT0;
          require('../utils/probeLogger').probe('AI用量',
            `链=${_usageChain} 模型=${model} 入=${u && u.prompt_tokens != null ? u.prompt_tokens : '-'}`
            + ` 出=${u && u.completion_tokens != null ? u.completion_tokens : '-'}`
            + ` 计=${u && u.total_tokens != null ? u.total_tokens : '-'}`
            + ` 提示字=${String(promptForValidation || '').length} 耗时=${ms}ms`
            + ` 兜底=${validated.meta.fellBack ? 1 : 0} 抢救=${validated.meta.salvaged ? 1 : 0}`);
        } catch (_) { /* 观测失败静默 */ }
        return validated;
      }

      // 理论上不可达（循环内必 return 或 throw）
      throw new Error('Invalid API response invalid');
    } catch (err) {
      const status = err.response?.status;
      const data = err.response?.data;
      Logger.error('[ModelProvider] 云端调用失败:', err.message, status ? `(HTTP ${status})` : '', data ? JSON.stringify(data).substring(0, 200) : '');
      // 2026-07-30 WATCH-014：失败原因落盘——终端 stdout 可丢（块缓冲+强杀），证据不丢
      require('../utils/aiCallErrorLog').logAiCallError({ source: 'ModelProvider.cloudCall', error: err });
      if (this.provider === 'hybrid') {
        return { text: this._fallbackSummary(prompt), meta: { fellBack: true } };
      }
      throw err;
    }
  }

  /**
   * 混合模式调用（预留）
   */
  async _callHybrid(prompt, options) {
    assertExternalAIAllowed('modelProvider._callHybrid');
    try {
      return await this._callCloud(prompt, options);
    } catch (err) {
      Logger.warn('[ModelProvider] 云端失败，切换本地模式');
      return { text: this._fallbackSummary(prompt), meta: { fellBack: true } };
    }
  }

  /**
   * 本地模式调用（预留）
   */
  async _callLocal(prompt, options) {
    assertExternalAIAllowed('modelProvider._callLocal');
    Logger.warn('[ModelProvider] 本地模式尚未实现，返回默认摘要');
    return { text: this._fallbackSummary(prompt), meta: { fellBack: true } };
  }

  /**
   * 校验凝练结果（DEBT-15 改造）：返回 { text, meta }
   *  - 拒绝服务 / 指令复述 → 整段丢弃（fellBack），这类内容确实无用
   *  - 列表模式 → salvage 抢救拼接（salvaged），保留 AI 语义——
   *    珠子体系最怕数据缺失而非质量下降（雷定音 2026-07-28）
   * @private
   */
  _validateCondenseResult(content, prompt) {
    const text = content.trim();
    const baseMeta = { salvaged: false, fellBack: false, refusal: false, echo: false };

    // === 1. 常见的 AI 拒绝服务检测 ===
    const errorPatterns = [
      /您还没有提供/,
      /请提供需要/,
      /似乎没有贴上来/,
      /需要我提炼的/,
      /没有收到/,
      /无法提炼/,
      /内容为空/,
      /缺少输入/,
      /没有具体内容/,
      /仅为标题/,
      /占位符/
    ];
    if (errorPatterns.some(p => p.test(text))) {
      Logger.warn('[ModelProvider] 检测到 AI 拒绝服务，回退到兜底摘要');
      return { text: this._fallbackSummary(prompt), meta: { ...baseMeta, fellBack: true, refusal: true } };
    }

    // === 2. 指令复述检测 ===
    const instructionEchoPatterns = [
      /^我们被要求/,
      /^请将以下/,
      /^事件是：/,
      /^(以下是|下面是|事件列表)/
    ];
    if (instructionEchoPatterns.some(re => re.test(text))) {
      Logger.warn('[ModelProvider] 检测到指令复述输出，回退到兜底摘要');
      return { text: this._fallbackSummary(prompt), meta: { ...baseMeta, fellBack: true, echo: true } };
    }

    // === 3. 列表模式 → salvage 抢救（DEBT-15：不再整段丢弃）===
    if (/^\s*(\d+[.、)）]|[-•*·]\s)/m.test(text)) {
      const salvaged = this._salvageListOutput(text);
      if (salvaged) {
        return { text: salvaged, meta: { ...baseMeta, salvaged: true } };
      }
      Logger.warn('[ModelProvider] 列表模式输出 salvage 失败，回退到兜底摘要');
      return { text: this._fallbackSummary(prompt), meta: { ...baseMeta, fellBack: true } };
    }

    return { text, meta: baseMeta };
  }

  /**
   * 列表输出抢救（DEBT-15）
   * 剥离序号/项目符号前缀，滤除元话语行，拼接为连贯段落。
   * 哲学：宁存次品，不丢珠子——质量可持续调优，数据一断全链皆断。
   * @param {String} text - AI 原始列表输出
   * @returns {String|null} 抢救后的段落文本；无有效内容返回 null
   * @private
   */
  _salvageListOutput(text) {
    const metaLinePatterns = /^(以下是|下面是|好的|当然|摘要如下|事件列表|总结如下|注[:：]|说明[:：])/;
    const items = text.split('\n')
      .map(line => line.trim())
      .map(line => line.replace(/^\d+[.、)）:：]\s*/, '').replace(/^[-•*·]\s+/, '').trim())
      .filter(line => line && !metaLinePatterns.test(line));
    if (items.length === 0) return null;
    let joined = items.join('；');
    if (!/[。！？!?]$/.test(joined)) joined += '。';
    return joined;
  }

  /**
   * 兜底摘要（无模型时的简单合并）
   * @param {string|Object} prompt - 纯字符串 prompt 或 {system, user} 结构化对象
   */
  _fallbackSummary(prompt) {
    // 兼容结构化 prompt：提取 user 部分的文本
    const promptText = (prompt && typeof prompt === 'object' && prompt.user)
      ? prompt.user
      : (typeof prompt === 'string' ? prompt : '');

    if (!promptText) {
      return '暂无事件摘要';
    }

    // 提取 prompt 中以 "- " 开头的条目（凝练 prompt 的常规格式）
    const entries = promptText.split('\n')
      .map(l => l.trim())
      .filter(l => l.startsWith('- ') || l.startsWith('• '));

    if (entries.length > 0) {
      // 有有效条目时，合并为中文摘要
      const first = entries[0].replace(/^[-•]\s*/, '');
      const last = entries[entries.length - 1].replace(/^[-•]\s*/, '');
      if (entries.length === 1) {
        return first;
      }
      if (entries.length <= 3) {
        return entries.map(e => e.replace(/^[-•]\s*/, '')).join('；');
      }
      return `${first} ……（共 ${entries.length} 条事件）…… ${last}`;
    }

    // 无条目时，取所有非空行
    const lines = promptText.split('\n').filter(line => line.trim());
    if (lines.length <= 3) {
      return lines.join('\n');
    }

    const first = lines[0];
    const last = lines[lines.length - 1];
    const midCount = lines.length - 2;

    return `${first}\n... (${midCount} 条中间事件)\n${last}`;
  }

  /**
   * 构建日摘要 Prompt
   * @param {Array} batch - 时辰级珠子数组
   * @param {string} celestialChangeSummary - 天象变化摘要（可选）
   * @returns {Object|null} {system, user} 结构化对象，或 null（无有效内容）
   */
  buildDayCondensePrompt(batch, celestialChangeSummary = '') {
    // P1-CB：日凝练层展开读取对话辰珠内部息数据
    // 共享珠(ownerType='scene')读 utteranceTypes；角色珠(ownerType='character')读 perceptions。
    // 月/年凝练只读上一层凝缩后的 summary，不再展开（元册24：日珠子本身就是凝缩态）。
    const expandedBatch = batch.map(b => {
      if (b.eventType !== 'dialogue') return b;
      const meta = b.vrc?.dialogue_meta;
      if (!meta) return b;
      const expansion = [];
      if (b.ownerType === 'scene' && meta.utteranceTypes?.length) {
        expansion.push(`[对话展开·发言序列] ${meta.utteranceTypes.join(' → ')}`);
      }
      // P2-CB：共享珠展开闭珠去向（意向衔接）
      // ★★M5b（TD-20261026-D6）：**只认"有落地地点"的去向**。
      //   病：M5 对非地点只剥 `sceneId`、保留 `summary`；若此处仍只判 summary，
      //   日凝练会把"她说要去落星剑宗"写成 `[对话闭珠·去向]` ⇒ 凝练成"她去了"（假到达）。
      //   ⇒ 条件加 `sceneId` 非空：话留在 summary/正文里，但不作为"已到达"进凝练。
      if (b.ownerType === 'scene' && meta.pendingDestination?.summary && meta.pendingDestination?.sceneId) {
        expansion.push(`[对话闭珠·去向] ${meta.pendingDestination.summary}`);
      }
      if (b.ownerType === 'character' && meta.perceptions?.length) {
        // TD-QMZ-PRE2 F2-3（雷定音 2026-08-10）：perceptions 混合 String（FIX-2A 存量）与对象
        // { text, source }（F2-2 新增）——join(' → ') 对对象会输出 [object Object] 污染凝练 Prompt，
        // 改为逐条取文本（String 直取，对象取 .text），缺失条目过滤。
        const perceptionTexts = meta.perceptions
          .map(p => (typeof p === 'string' ? p : p?.text))
          .filter(t => typeof t === 'string' && t.length > 0);
        if (perceptionTexts.length) {
          expansion.push(`[对话展开·角色感知] ${perceptionTexts.join(' → ')}`);
        }
      }
      // P2-CB：角色珠展开独白摘要
      if (b.ownerType === 'character' && meta.monologueRefs?.length) {
        const monoSummaries = meta.monologueRefs.map(m => m.summary).filter(Boolean).join(' / ');
        if (monoSummaries) expansion.push(`[对话闭珠·独白] ${monoSummaries}`);
      }
      if (expansion.length === 0) return b;
      // QMZ-20260813-004（2026-08-13）：{...b} 对 mongoose document 展开会丢失 eventType/spacetime
      // 等非 own 可枚举字段（schema 字段经 getter 访问），导致日凝练 prompt 输出「?时【undefined】」。
      // 改用 toObject() 转 plain object 再展开，两种入参（document / lean 对象）均安全。
      return {
        ...(b.toObject ? b.toObject() : b),
        summary: `${b.summary || ''}\n${expansion.join('\n')}`
      };
    });

    // QMZ-20260813-006（2026-08-13 雷）：时辰按十二时辰名渲染（如「戌时」），非数字「10时」。
    // 游戏内时间 hour 为 0-11 时辰索引（非 24 小时制）；hourName 已在写入侧补齐，优先取，
    // 缺失时回退 HOUR_NAMES[hour]，再无则「某时」。
    const fmtHour = (sp) => {
      if (sp?.hourName) return sp.hourName;
      if (sp?.hour != null) return HOUR_NAMES[sp.hour] || `${sp.hour}时`;
      return '某时';
    };

    const entries = expandedBatch.map(b => {
      const text = b.summary || b.flesh || '';
      // 过滤掉已知的 AI 错误提示残留
      if (/您还没有提供|请提供需要|似乎没有贴上来/.test(text)) {
        return { time: fmtHour(b.spacetime), type: b.eventType, summary: '[事件内容缺失]' };
      }
      return { time: fmtHour(b.spacetime), type: b.eventType, summary: text || '无摘要' };
    });

    // 如果所有条目都为空或无效，直接返回兜底摘要，不调用 AI
    const validCount = expandedBatch.filter(b => {
      const t = b.summary || b.flesh || '';
      return t.trim() && !/您还没有提供|请提供需要|似乎没有贴上来/.test(t);
    }).length;

    if (validCount === 0) {
      Logger.warn('[ModelProvider] 日凝练批次中无有效内容，跳过 AI 调用');
      return null; // 由调用方处理
    }

    // DEBT-15 A层：输入改为纯文本行（JSON 数组会诱导模型用列表回答），
    // 输出契约明确化 + 正面示例，源头减少列表输出
    const lines = entries.map(e => `${e.time}【${e.type}】${e.summary}`).join('\n');

    return {
      system: `你是大荒九丘的史官。职责是将一天内发生的多个时辰级事件，提炼成1~3条叙事性日摘要。
要求：
- 融合多条事件为连贯叙事，禁止逐条罗列
- 保留关键转折和情感变化
- 每条摘要50~150字
- 禁止输出"以下是""事件列表""我们被要求""用户要求"等元话语
- 禁止使用【】包裹的段落标记（如【dialogue】【场景】）
- 禁止使用 ◆ 角色块格式
- 严禁使用序号（1. 2. 3.）、项目符号（- •）或任何列表格式
输出风格示例：辰时，她在檐下拢了拢衣襟，檐角的雨线垂到门槛边，一寸一寸地短。午时风起，窗纸上的影动了动，她数着外头的脚步声，等一件自己也说不清的事。`,
      // 2026-08-24 雷疑虑「写死 NPC」审计钓出：风格示例去角色名/去具体事件——凝练是任意角色/任意场景的，示例只保风格骨架（时辰+动作+意象）

      user: `请将以下 ${batch.length} 个时辰事件凝练为日摘要：

${lines}

${celestialChangeSummary ? '【当日天象变化】\n' + celestialChangeSummary + '\n' : ''}
请直接输出连贯的叙事段落（1~3 段，段间空一行），不要解释，不要元话语，不要【】标记，不要 ◆ 角色块，不要序号。`
    };
  }

  /**
   * 构建月摘要 Prompt
   */
  buildMonthCondensePrompt(daySummaries) {
    const validSummaries = daySummaries.filter(s => {
      const t = s || '';
      return t.trim() && !/您还没有提供|请提供需要|似乎没有贴上来/.test(t);
    });

    if (validSummaries.length === 0) {
      Logger.warn('[ModelProvider] 月凝练批次中无有效内容');
      return null;
    }

    const lines = validSummaries.map((s, i) => `第${i + 1}日：${s}`).join('\n');

    return {
      system: `你是大荒九丘的史官。职责是将多日的日摘要提炼成1条月志，保留月度叙事脉络。
要求：
- 融合多日事件为连贯月度叙事，禁止逐条罗列
- 保留月度关键转折和情感变化
- 月志100~200字
- 禁止输出"以下是""事件列表""我们被要求"等元话语
- 严禁使用序号（1. 2. 3.）、项目符号（- •）或任何列表格式`,

      user: `请将以下日摘要凝练为月志：

${lines}

请直接输出连贯的月志段落，不要解释，不要序号。`
    };
  }

  /**
   * 角色视角月凝练 Prompt（TD-P40P0，2026-08-13 雷定音 · 千目凝珠 Phase 4 分布式凝练）
   *
   * 与 buildMonthCondensePrompt（客观编年，共享月珠 summary，保留不动）并存的第二条 Prompt：
   * - 输入：当月客观编年（共享月珠 summary，世界的容器，作对照锚）+ 她的日视角序列
   *   （她参与的日珠 subjectiveVersions[charId].viewpoint，调用方已按日标注时序）
   * - 输出：她眼中的这个月——以她的视角、她的在意、她的归因，500 字内 viewpoint
   *   （与日珠 viewpoint 同字段语义，跨层一致）
   *
   * 哲学锚：元册 19 §4.1——「她们共享同一时间层，但凝练出的月珠应该完全不同」。
   *
   * 拓展点（P0-3 备注）：
   *   1. 时间层级：本结构可沿用于年视角（TD-P40P1）乃至元/会/运/世更高层级
   *      （雷 08-13 提示更少频率），凝练频率随层级递增而递减。
   *   2. 素材过滤粒度：当前素材=她参与的珠子（memoryFilter V0，雷定音②）；
   *      后续如需「在场但未参与」等细粒度，在调用方 filter 处扩展。
   *
   * @param {Object} opts - { charName, objectiveSummary, dayViewpoints }
   * @returns {Object|null} {system, user} 或 null（无有效日视角素材）
   */
  /**
   * 月视角 Prompt（EXP-2，2026-08-15 雷定音 · 月-A 定稿模板接入）
   *
   * 月-A 定稿四要素（DESIGN-20260815-EXP-PROMPTS §二）：
   *   1. 【这个月的事件日】按日序：第X日：{事件句}——她的日视角（事件锚可回溯，EXP-002）
   *   2. 【当月客观编年】世界容器
   *   3. 至少指涉 3 个可考事件（引用上面列表的对话原句/场景）
   *   4. 【玩家身份】段（EXP-014）
   * 素材过滤：dayViewpoints 仅真实事件日（骨架日不参与——EXP-007 拦截就绪前临时过滤）
   *
   * @param {Object} opts - { charName, hexagram, objectiveSummary, dayViewpoints, playerIdentity, dayEvents }
   *   - dayViewpoints: ['第X日：{她的日视角}', ...]（调用方已按日序标注）
   *   - dayEvents: ['第X日：{事件句}', ...]（每颗日珠的事件句，用于事件锚可回溯）
   *   - playerIdentity: {name, gender, hexagram} | null
   * @returns {Object|null} {system, user} 或 null（无有效日视角素材）
   */
  buildMonthPerspectivePrompt({ charName, hexagram = '', objectiveSummary = '', dayViewpoints = [], playerIdentity = null, dayEvents = [], congenitalSixYaoText = '', previousManifestation = {} } = {}, options = {}) {
    const validViewpoints = (dayViewpoints || []).filter(v => typeof v === 'string' && v.trim());
    if (validViewpoints.length === 0) {
      Logger.warn('[ModelProvider] 月视角凝练：无有效日视角素材');
      return null;
    }

    // ★TD-20261228-EMERGENCE-DIRECTOR（追补月层收口）原旨：全月统一同一指代、不把同一人说成两个人。
    // ★M5（2027-01-01 主干治理总纲）修订：统一的方向是归一到存档正名（playerIdentity.name），而非盲跟素材内旧名/类别词——
    //   素材里的「玩家」「殿下」或历史旧名凡指玩家本人者一律归一到正名，正名来自存档 userCharacter.name（UC-ISO）。
    const _emgV2 = require('./emergenceContract').isEmergenceV2(options.emergenceV2);
    const playerBlock = _emgV2
      ? (playerIdentity?.name
        ? `【玩家身份】${playerIdentity.name}（玩家指代说明：下方【这个月的事件日】视角素材中若出现对玩家的称呼，如「玩家」「殿下」或其他历史旧名，凡指玩家本人者均归一为同一人「${playerIdentity.name}」；本段回望涉及玩家时统一用名字「${playerIdentity.name}」指代，不用「他/她」模糊代词，也不另换名字把同一人说成两个人。素材未涉及玩家言行时不另造玩家言行。）`
        : '')
      : (playerIdentity?.name
        ? `【玩家身份】${playerIdentity.name}（${playerIdentity.gender || '未知'}，本命卦：${playerIdentity.hexagram || '未知'}）——与她对话的那个人。涉及他时用名字「${playerIdentity.name}」指代（首现必用名），不用「他/她」模糊指代。素材中「玩家」即 ${playerIdentity.name}。`
        : '');

    // 事件日列表（dayEvents 优先；缺省回退到日视角本身——其内已含事件锚）
    const eventsBlock = (dayEvents && dayEvents.length)
      ? dayEvents.join('\n')
      : validViewpoints.join('\n');

    return {
      system: `你是${charName}（本命卦：${hexagram || '未知'}）。以她的第一人称回望这个月。
要求：
- 第一人称书写「我眼中的这个月」——你的在意、你的归因、你的情感脉络
- 至少指涉 3 个可考事件（引用【这个月的事件日】列表中的对话原句或场景，读者能对应上）
- 事件是血肉，感受是魂魄——不要通篇抽象感悟
- 意象保持本色，但这是"一个月"，允许意象在月末比月初更深/更透（成长感）
- 若某日只有一句"今日无甚可说"，不必提及
- 200~500字
- 禁止输出"以下是""作为AI"等元话语
- 严禁使用序号（1. 2. 3.）、项目符号（- •）或任何列表格式`,

      user: `${playerBlock}
【这个月的事件日】（按日序——真实事件日，事件可回溯）
${eventsBlock}

【当月客观编年】
${objectiveSummary || '（无）'}

${congenitalSixYaoText ? '【上一级显影·融合重画素材】（素材仅供凝练，不得写入 JSON 输出）\n先天爻辞（锚）：\n' + congenitalSixYaoText : ''}${Object.keys(previousManifestation || {}).length ? '当前显影（上一级）：' + Object.entries(previousManifestation || {}).map(([k, v]) => '第' + (Number(k) + 1) + '爻：' + String(v).slice(0, 120)).join(' ｜ ') + '\n' : ''}——若判定触动某爻：以「先天爻辞（锚）+ 上一级显影（上一态）+ 本月经历」融合重写该爻显影（写出变化演进）\n\n// Y-E3 观法二（2026-08-25 雷定音）：月级累积复核——辰级即时/日级复盘之上的月级复盘观
【本月累积爻变复核】请判断：这一个月（她的日视角链）是否存在跨日累积的爻变触动（月级大势）——
若累积触动某一爻，给出 monthYaoReview（同 dayYaoReview 结构：touched/yaoPosition/driftDirection/driftAmount/manifestationText/rationale）；manifestationText 1200 字内（融合先天爻辞与上一级显影的演进——不是自由发挥）；无明显累积则 touched=false。

请以你的视角凝练这个月，严格按 JSON 输出：{"perspective":"…","monthYaoReview":{"touched":false}}`
    };
  }

  /**
   * 构建年摘要 Prompt
   */
  buildYearCondensePrompt(monthSummaries) {
    const validSummaries = monthSummaries.filter(s => {
      const t = s || '';
      return t.trim() && !/您还没有提供|请提供需要|似乎没有贴上来/.test(t);
    });

    if (validSummaries.length === 0) {
      Logger.warn('[ModelProvider] 年凝练批次中无有效内容');
      return null;
    }

    const lines = validSummaries.map((s, i) => `第${i + 1}月：${s}`).join('\n');

    return {
      system: `你是大荒九丘的史官。职责是将多个月的月志提炼成1条年表，保留年度骨架叙事。
要求：
- 融合多月事件为连贯年度叙事，禁止逐条罗列
- 保留年度关键转折和情感变化
- 年表100~200字
- 禁止输出"以下是""事件列表""我们被要求"等元话语
- 严禁使用序号（1. 2. 3.）、项目符号（- •）或任何列表格式`,

      user: `请将以下月志凝练为年表：

${lines}

请直接输出连贯的年表段落，不要解释，不要序号。`
    };
  }

  /**
   * 角色视角年凝练 Prompt（TD-P40P1，2026-08-13 雷定音 · 千目凝珠 Phase 4 分布式凝练）
   *
   * 与 buildYearCondensePrompt（客观编年，共享年珠 summary，保留不动）并存的第二条 Prompt：
   * - 输入：全年客观编年（共享年珠 summary）+ 她的月视角序列
   *   （她参与的月珠 subjectiveVersions[charId].viewpoint，调用方已按月标注时序）
   * - 输出：她眼中的这一年——她的成长、她的归因、她变成了谁，500 字内 viewpoint
   *
   * 哲学锚：28 号元册——年珠 =「她是谁」的载体；分布式年珠 = 每个角色的自我叙事。
   * 素材链：她的辰珠记忆 → 她的日视角 → 她的月视角 → 她的年视角（四层逐层升维）。
   *
   * @param {Object} opts - { charName, objectiveSummary, monthViewpoints }
   * @returns {Object|null} {system, user} 或 null（无有效月视角素材）
   */
  /**
   * 年视角 Prompt（EXP-3，2026-08-15 雷定音 · 年-A 定稿模板接入）
   *
   * 年-A 定稿要素（DESIGN-20260815-EXP-PROMPTS §三）：
   *   1. 起点→转折→终点各锚定可考事件（成长弧线）
   *   2. 结尾"这一年之后，我是谁"（成长结论，非感悟空转）
   *   3. 素材不足时不得虚构其他月份事件（鲁棒性——实测 1 月素材未虚构）
   *   4. 【玩家身份】段（EXP-014）
   *   5. 「素材中'第 X 日/月'指该月/年内的时序」说明（实测小优化：月内日期不误读为年）
   *
   * @param {Object} opts - { charName, hexagram, objectiveSummary, monthViewpoints, playerIdentity }
   *   - monthViewpoints: ['第X月：{她的月视角}', ...]（调用方已按月标注时序）
   *   - playerIdentity: {name, gender, hexagram} | null
   * @returns {Object|null} {system, user} 或 null（无有效月视角素材）
   */
  buildYearPerspectivePrompt({ charName, hexagram = '', objectiveSummary = '', monthViewpoints = [], playerIdentity = null, congenitalSixYaoText = '', previousManifestation = {} } = {}) {
    const validViewpoints = (monthViewpoints || []).filter(v => typeof v === 'string' && v.trim());
    if (validViewpoints.length === 0) {
      Logger.warn('[ModelProvider] 年视角凝练：无有效月视角素材');
      return null;
    }

    const playerBlock = playerIdentity?.name
      ? `【玩家身份】${playerIdentity.name}（${playerIdentity.gender || '未知'}，本命卦：${playerIdentity.hexagram || '未知'}）——与她对话的那个人。涉及他时用名字「${playerIdentity.name}」指代（首现必用名），不用「他/她」模糊指代。素材中「玩家」即 ${playerIdentity.name}。`
      : '';

    return {
      system: `你是${charName}（本命卦：${hexagram || '未知'}）。以她的第一人称回望这一年。
要求：
- 这一年从哪件事开始，到哪件事结束（各锚定一个可考事件）
- 中间发生了什么让她变了（2~3 个转折事件 + 她的归因）
- 结尾一句"这一年之后，我是谁"（成长结论，不是感悟空转）
- 素材不足时不得虚构其他月份的事件——只凝练现有素材
- 素材中"第 X 日/月"指该月/年内的时序（第3月=这一年第三个月，第7日=那个月里的第七天）
- 300~600字
- 禁止输出"以下是""作为AI"等元话语
- 严禁使用序号（1. 2. 3.）、项目符号（- •）或任何列表格式`,

      user: `${playerBlock}
【这一年的月视角】（按月份序）
${validViewpoints.join('\n')}

【这一年的客观编年】
${objectiveSummary || '（无）'}

${congenitalSixYaoText ? '【上一级显影·融合重画素材】（素材仅供凝练，不得写入 JSON 输出）\n先天爻辞（锚）：\n' + congenitalSixYaoText : ''}${Object.keys(previousManifestation || {}).length ? '当前显影（上一级）：' + Object.entries(previousManifestation || {}).map(([k, v]) => '第' + (Number(k) + 1) + '爻：' + String(v).slice(0, 120)).join(' ｜ ') + '\n' : ''}——若判定触动某爻：以「先天爻辞（锚）+ 上一级显影（上一态）+ 本年经历」融合重写该爻显影（写出变化演进）\n\n// Y-E3 观法二（2026-08-25 雷定音）：年级累积复核——辰/日/月之上的年度复盘观
【本年累积爻变复核】请判断：这一年（她的月视角链）是否存在跨月累积的爻变触动（年度大势——她变成了谁）——
若累积触动某一爻，给出 yearYaoReview（同 dayYaoReview 结构：touched/yaoPosition/driftDirection/driftAmount/manifestationText/rationale）；manifestationText 1200 字内（融合先天爻辞与上一级显影的演进——不是自由发挥）；无明显累积则 touched=false。

请以你的视角凝练这一年，严格按 JSON 输出：{"perspective":"…","yearYaoReview":{"touched":false}}`
    };
  }

  /**
   * 构建场景凝练 Prompt（Task-SCENE-01 新增）
   * 场景凝练侧重空间氛围变化 + 事件聚合，而非角色叙事
   *
   * @param {Array} beads - 源珠子数组
   * @param {Object} options - { targetLayerType, depth }
   * @returns {Object|null} {system, user} 或 null
   */
  buildSceneCondensePrompt(beads, options = {}) {
    const { targetLayerType, depth } = options;

    const validEntries = beads.map(b => {
      const text = b.summary || b.flesh || '';
      if (/您还没有提供|请提供需要|似乎没有贴上来/.test(text)) {
        return null;
      }
      const locationHint = b.metadata?.escalationType === 'spatial' && b.metadata?.childSceneId
        ? ` [子场景: ${b.metadata.childSceneId}]`
        : '';
      // ★D-2 A（2026-12-17）：共享对话珠 ownerType='scene' 的日凝练走场景链
      //   （consolidateScene → buildSceneCondensePrompt）；只读 metadata.stay/inviteDecision，
      //   无键时 summary/locationHint 与旧形逐字一致。
      const closeOutcomeLines = (b.ownerType === 'scene' && b.eventType === 'dialogue')
        ? buildDialogueCloseOutcomeLines(b.metadata)
        : [];
      return {
        summary: (text || '无摘要') + locationHint
          + (closeOutcomeLines.length ? `\n${closeOutcomeLines.join('\n')}` : '')
      };
    }).filter(Boolean);

    if (validEntries.length === 0) {
      Logger.warn('[ModelProvider] 场景凝练批次中无有效内容');
      return null;
    }

    const depthLabel = targetLayerType || '场景';
    const depthHint = depth ? `（depth=${depth}）` : '';
    const lines = validEntries.map(e => `· ${e.summary}`).join('\n');

    return {
      system: `你是大荒九丘的场景史官。职责是将场景事件凝练为1条空间氛围侧写${depthHint}。
要求：
- 侧重场域变化、空间氛围演变、重要事件对场景的影响
- 禁止描述具体角色行为，禁止逐条罗列事件
- 侧写100~200字
- 禁止输出"以下是""事件列表""我们被要求"等元话语
- 严禁使用序号（1. 2. 3.）、项目符号（- •）或任何列表格式`,

      user: `请将以下场景事件凝练为${depthLabel}级空间氛围侧写：

${lines}

请直接输出连贯的侧写段落，不要解释，不要序号。`
    };
  }

  /**
   * 构建辰级凝练 Prompt（封珠即凝 TD-P39P0，2026-08-12 雷定音）
   *
   * 哲学锚点：元册19 主链路「凝」+ 照鉴辞「鉴」+ 元册28 辰珠展开态——
   * 对话珠封珠收拢时，把 1-9 息气血凝成「她曾如此」的角色记忆珠。
   * 与独白（viewpoint=此刻的内心）同载体两种时态：memory=凝出的她曾如此。
   *
   * @param {Object} params
   * @param {Object} params.character - 角色文档或锚点（至少含 name）
   * @param {Array}  params.segments - 共享珠气血全文 [{ speakerId, speakerName, text }]
   * @param {Array}  [params.perceptions] - 她的实时感知（String 或 { text, source } 混合，对齐 F2-3 防御）
   * @param {Array}  [params.monologueRefs] - 她的独白摘要 [{ characterId, summary }]
   * @param {String} [params.scene] - 场景标识
   * @param {String} [params.gameDate] - 游戏内日期（YYYY-MM-DD）
   * @returns {Object|null} {system, user} 结构化 Prompt；无有效气血返回 null（调用方兜底）
   */
  buildChenCondensePrompt({ character, segments = [], perceptions = [], monologueRefs = [], scene = '', gameDate = '', yaoWitnesses = [], beadMetadata = null, playerIdentity = null, yaoStateContext = null } = {}) {
    // 2026-12-25 雷定音 Q5：缺名兜底不再硬编码 '她'（按性别代词或中性 '该角色'）；有 character.name 时完全不变
    const { genderShort: _gs, pronounFor: _pf } = require('../utils/genderPromptSupport');
    const name = character?.name || _pf(character?.gender) || '该角色';
    const charId = character?._id?.toString?.() || character?.id || '';

    const validSegments = (Array.isArray(segments) ? segments : [])
      .filter(s => (s?.text || '').trim());
    if (!validSegments.length) {
      Logger.warn(`[ModelProvider] 辰级凝练无有效气血，返回 null: ${name}`);
      return null;
    }

    // ★★T-05 / B2甲-2（Y-B1=甲 · P1 §一 B2-5）：**可选**来路变爻见证块。
    //   无见证 ⇒ 两段均为 ''（下面模板插值不改变任何字符 ⇒ prompt/args 零回归）；
    //   ★同一 condenseEx、同一 yaoVerdict 契约：不新增 AI 调用、不改变 0–5/单爻/touched 默认 false。
    const witnessList = (Array.isArray(yaoWitnesses) ? yaoWitnesses : [])
      .filter(w => w && w.triggered === true);
    const witnessSystemBlock = witnessList.length
      ? `\n\n【来路变爻见证】（规则读数，不是已裁定的爻变）
- 下列见证只说明：她来路上某一程的路径张力越阈，规则记为「来复」；它没有爻位、没有方向、没有量。
- 请把它当作她来路上的一段经历一并判：touched 仍默认 false；若判触动，仍只填一根爻 0~5，「来复」不是爻位。
- 见证不要求必变爻；是否触动、往哪边走、动多少，全由你按这段经历判。`
      : '';
    const witnessUserBlock = witnessList.length
      ? `\n\n【来路变爻见证】\n${witnessList.map(w => {
        const at = (w.atBreath === null || w.atBreath === undefined) ? '?' : w.atBreath;
        return `- 第${at}息·${w.triggerPosition || '来复'}（${w.triggerKind || 'mutation'}）：张力=${(w.tension === null || w.tension === undefined) ? '-' : w.tension}；`
          + `前气「${w.preState || '?'}」→「${w.postState || '?'}」；路径卦=${w.pathHexagram || '-'}；`
          + `起止=${w.fromScene || '?'}→${w.toScene || '?'}`;
      }).join('\n')}`
      : '';

    // ★D-2 A（2026-12-17）：把共享珠封珠时已写的去留/邀约判定作为只读事实交给辰凝；
    //   无相关 metadata ⇒ 空串，prompt 与既有形状逐字一致。
    const closeOutcomeLines = buildDialogueCloseOutcomeLines(beadMetadata);
    const closeOutcomeBlock = closeOutcomeLines.length
      ? `\n\n【封珠结果（只读，不再推断）】\n${closeOutcomeLines.map(l => `- ${l}`).join('\n')}`
      : '';
    // Y-B7（缺省/null/空对象 ⇒ 空串 ⇒ system/user 与改前逐字节相同）
    const { systemBlock: yaoStateSystemBlock, userBlock: yaoStateUserBlock } = _buildYaoStateContextBlocks(yaoStateContext);

    // 气血全文注入，她的发言以「我」标记（角色视角锚点）
    // 2026-12-25 雷定音 Q5：传 playerIdentity.name 时玩家段标签用真名+玩家+性别+公开身份（如「荒逆（玩家，男，散修）」）；
    // playerIdentity 缺省 null ⇒ speaker 与旧版逐字一致（零规则文案、不改原文 text）。
    const _pIdName = String(playerIdentity?.name || '').trim();
    const fleshLines = validSegments.map(s => {
      const isHer = (charId && String(s.speakerId) === charId) || s.speakerName === name;
      let speaker = isHer ? `我（${name}）` : (s.speakerName || s.speakerId || '???');
      if (playerIdentity && _pIdName && !isHer && (s.speakerId === 'player' || s.speakerName === '玩家')) {
        const g = _gs(playerIdentity.gender);
        const t = String(playerIdentity.title || '').trim().slice(0, 20);
        speaker = `${_pIdName}（玩家${g ? '，' + g : ''}${t ? '，' + t : ''}）`;
      }
      return `${speaker}: ${(s.text || '').trim()}`;
    }).join('\n');

    // TD-QMZ-PRE2 F2-3 防御：perceptions 混合 String（存量）与 { text, source }（新增）
    const perceptionTexts = (Array.isArray(perceptions) ? perceptions : [])
      .map(p => (typeof p === 'string' ? p : p?.text))
      .filter(t => typeof t === 'string' && t.trim());
    const perceptionBlock = perceptionTexts.length
      ? `\n【我的实时感知】\n${perceptionTexts.join('\n')}`
      : '';

    const monologueTexts = (Array.isArray(monologueRefs) ? monologueRefs : [])
      .map(m => m?.summary)
      .filter(t => typeof t === 'string' && t.trim());
    const monologueBlock = monologueTexts.length
      ? `\n【我当时的内心独白】\n${monologueTexts.join('\n')}`
      : '';

    // ★TD-20261126-TOLDSPEAKER（F-46 · MASTER-20261126-VIEWPOINT 批1）：【可被告知的人】封闭集——
    //   与写口 `toldSpeakerResolver` **同一函数**构建（候选定义只有一处，防 Prompt 候选与写口候选漂移）；
    //   排除她自己与旁白、玩家单列。`heardHint.from` 只能逐字取自此处。
    //   无候选（只有旁白/她自己）⇒ 明写 worth 必须 false、不得编 from。
    const toldCandidates = buildToldCandidates({ segments: validSegments, selfId: charId, selfName: name });
    const toldCandidateBlock = toldCandidates.length
      ? `\n\n【可被告知的人】（heardHint.from 必须逐字取自下列之一；不在此列不得填）\n${toldCandidates.map(c => `- ${c.label}`).join('\n')}`
      : '\n\n【可被告知的人】（本场没有可归属的说话人——heardHint.worth 必须为 false，不得编造 from）';

    return {
      system: `你是${name}的记忆凝练者。一场对话刚刚结束，你要把这场对话凝成${name}心中留下的一段记忆，并判定这场经历是否触动了她的命爻（TD-YAOENGINE-E1 辰凝判定相）。

【记忆凝练要求】
- 以${name}的第一人称写（"我"），200~500字
- 写她记住了什么：对方说了什么、做了什么；她在意什么；她如何归因；她对对方的关系感觉有何变化
- 这是「她曾如此」的记忆，不是「此刻所想」的独白——不复述逐句对话，要凝出留在心里的东西
- 禁止输出"以下是""这段对话"等元话语，禁止序号与列表格式

【爻变判定要求】（yaoVerdict）
- 爻变=角色潜意识的自变（「我经历了什么，因此我变了」），不是天道俯瞰的统一裁定
- touched：大多数对话不足以动爻，默认 false。只有这场经历真正冲击了她的某一爻才 true
- 一次最多触动一根爻（铁律）：yaoPosition 只填 0~5 一个整数（0=初爻…5=上爻）
- driftDirection：她**此刻**往哪边走——"yang"=向更开/更阳的一侧（更近、更松、更愿意），"yin"=向更闭/更阴的一侧（更远、更紧、更收回）
- ★方向**由你按 rationale 判**，不查先天、不套固定口诀（"阴爻必向阳/阳爻必向阴"已废）；命爻已经翻过一侧的，**回动同样合法**
  （结构层只把方向**记进账**供审计——与先天不一致不算错，也不会改你的判断）
- driftAmount：0~1 偏移量，按触动深度自定。参考量级：「雨夜共沉默」约 0.3，「为他挡剑」约 0.4
- rationale：判爻理由（一句话，可审计）；postManifest：仅当偏移跨越阴阳临界（0.5）时填改写后的爻形相描述，通常 null${witnessSystemBlock}${yaoStateSystemBlock}

【听闻判定】（heardHint · ★TD-INTELSPREAD-T3 / ★TD-20261126-TOLDSPEAKER）
- 这场对话里若有某位在场者告诉了你一件**值得记住**的事（消息/身份/秘密/托付/约定……），填 heardHint；
- from：谁告诉你的（worth=true 时**必填**）——必须**逐字**取自【可被告知的人】之一；不在此列不得填；
- worth：默认 false——寒暄、闲谈、重复你已知的事不值得记；★不确定是谁说的 ⇒ worth=false，不得猜；
- what：贴着该说话人明说内容的一句转述（≤80字）——只写该说话人**明说或明确指涉**的内容，贴着原意压缩、不得引入该说话人未提及的事实/人名/场景（D-1 贴源精神）；★必须写清来源主语：用「<说话人本名>说/称……」或客观第三人称主语（对话行前缀标作「某某（玩家，男，散修）」或「某某（玩家）」时，该说话人本名就是括号前的「某某」，直接写该本名，不要只写「玩家」二字），禁止把说话人的事写成听者第一人称「我」做主语；不得升级情态（禁止把含糊/暗示升级成「她自陈 X」「她承认 X」这类明确自白，但带说话人姓名的客观转述不在此限）；
- stance：你信不信（信|半信|疑）。${toldCandidateBlock}

【输出格式】严格 JSON，不要任何解释或 markdown：
{"summary":"记忆文本","yaoVerdict":{"touched":false,"yaoPosition":null,"driftDirection":null,"driftAmount":null,"rationale":"","postManifest":null},"heardHint":{"worth":false,"from":"","what":"","stance":""}}`,

      user: `【时间】${gameDate || '未知'}
【场景】${scene || '未知'}
【对话气血】—— 这场对话的原文（我的发言以「我」标记）
${fleshLines}${perceptionBlock}${monologueBlock}${witnessUserBlock}${closeOutcomeBlock}${yaoStateUserBlock}

请输出严格 JSON（summary + yaoVerdict + heardHint），不要解释，不要 markdown 代码块。`
    };
  }
}

// ★★导出**实例**（全仓既有用法：`require('./modelProvider')` 当单例用）——顺带挂上**唯一来源常量**，
//    供 `dialogueService` 等上层引用（2026-09-24：把"同值不同源"的两处 50000 收成一处）。
const modelProviderInstance = new ModelProvider();
modelProviderInstance.AI_BOOST_TOKENS = AI_BOOST_TOKENS;
// ★D-2 A（2026-12-17）：场景凝练单珠退化支（coreChain）也要用同一份闭珠结果行格式。
modelProviderInstance.buildDialogueCloseOutcomeLines = buildDialogueCloseOutcomeLines;
// Y-B7 纯函数测试导出（不参与 prompt 构造外部行为，仅供锚与离线评测脚本直接调用）
modelProviderInstance._buildYaoStateContextBlocks = _buildYaoStateContextBlocks;
modelProviderInstance._yaoDriftTierLabel = yaoDriftTierLabel;
module.exports = modelProviderInstance;
