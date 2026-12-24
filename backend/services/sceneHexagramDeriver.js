const Logger = require('../utils/logger');
const axios = require('axios');
const { assertExternalAIAllowed } = require('../utils/testExternalAiGuard');

// 【Phase 0 重构】引用共享数据模块，消除重复定义
// EIGHT_TRIGRAMS.element 已统一为五行属性（金/木/水/火/土）
// 自然属性保留在 wuxingNature 字段中
const { EIGHT_TRIGRAMS, HEXAGRAM_TEXTS } = require('../constants/trigram-core');

// 后天八卦方位 → 卦名
const BEARING_TO_TRIGRAM = {
  '北': '坎', '南': '离', '东': '震', '西': '兑',
  '东北': '艮', '东南': '巽', '西南': '坤', '西北': '乾'
};

// 先天序数 → 卦名 (1~8)
const PRIMORDIAL_ORDER = ['乾', '兑', '离', '震', '巽', '坎', '艮', '坤'];

// 六十四卦查表 (上卦+下卦 → 卦名)
// 使用自然属性组合，如 震(雷)+坎(水) = 雷水解
const HEXAGRAM_LOOKUP = {
  // 八纯卦
  '乾乾': '乾为天', '兑兑': '兑为泽', '离离': '离为火', '震震': '震为雷',
  '巽巽': '巽为风', '坎坎': '坎为水', '艮艮': '艮为山', '坤坤': '坤为地',
  // 常用组合卦
  '震坎': '雷水解', '坎离': '水火既济', '离坎': '水火未济',
  '坎乾': '水天需', '坎巽': '水风井', '坎艮': '水山蹇', '坎兑': '水泽节', '坎震': '水雷屯',
  '离震': '火雷噬嗑', '离乾': '火天大有', '离巽': '火风鼎', '离兑': '火泽睽', '离艮': '火山旅', // W-B-0b R11（B-13）补缺：火山旅（离上艮下）——先天数=上卦离=3（trigram-core.js HEXAGRAM_TEXTS 已在册）
  '震坤': '雷地豫', '震离': '雷火丰', '震艮': '雷山小过', '震巽': '雷风恒', '震兑': '雷泽归妹',
  '艮震': '山雷颐', '艮巽': '山风蛊', '艮兑': '山泽损', '艮坤': '山地剥', '艮乾': '山天大畜', '艮坎': '山水蒙', '艮离': '山火贲',
  '巽乾': '风天小畜', '巽坤': '风地观', '巽坎': '风水涣', '巽离': '风火家人', '巽艮': '风山渐', '巽兑': '风泽中孚', '巽震': '风雷益',
  '兑乾': '泽天夬', '兑坤': '泽地萃', '兑坎': '泽水困', '兑离': '泽火革', '兑震': '泽雷随', '兑艮': '泽山咸', '兑巽': '泽风大过',
  '乾震': '天雷无妄', '乾坎': '天水讼', '乾艮': '天山遁', '乾巽': '天风姤', '乾离': '天火同人', '乾兑': '天泽履',
  '坤震': '地雷复', '坤坎': '地水师', '坤艮': '地山谦', '坤巽': '地风升', '坤兑': '地泽临', '坤乾': '地天泰', '坤离': '地火明夷', // W-B-0b R11（B-13）补缺：地火明夷（坤上离下）——先天数=上卦坤=8（trigram-core.js HEXAGRAM_TEXTS 已在册）
  '震乾': '雷天大壮',
  '坎坤': '水地比',
  '离坤': '火地晋',
  '乾坤': '天地否'
};

// 【Phase 0 重构】HEXAGRAM_TEXTS 与 EIGHT_TRIGRAMS 已迁移至 trigram-core.js
// 注意：trigram-core.js 中的 EIGHT_TRIGRAMS.element 现为五行属性（金/木/水/火/土）
//       如需自然属性，请使用 EIGHT_TRIGRAMS.wuxingNature（天/地/雷/风/水/火/山/泽）

// 六观维度定义
const SIX_VIEW_DIMENSIONS = [
  { key: '地底', yaoIndex: 0, yaoName: '初爻', desc: '场景最深层的地下结构、根基、隐藏空间' },
  { key: '地表', yaoIndex: 1, yaoName: '二爻', desc: '地面层面的物理环境、地貌、建筑外观' },
  { key: '人境', yaoIndex: 2, yaoName: '三爻', desc: '人类/生灵活动的层面、社会空间、交互区域' },
  { key: '天际', yaoIndex: 3, yaoName: '四爻', desc: '天空、远景、上位者视角、宏大叙事层面' },
  { key: '灵脉', yaoIndex: 4, yaoName: '五爻', desc: '灵气流动、能量节点、精神/玄学层面' },
  { key: '虚空', yaoIndex: 5, yaoName: '上爻', desc: '最高维度的空间感知、边界之外、终极意象' }
];

class SceneHexagramDeriver {

  /**
   * 从数字推导先天八卦 (1~8 → 乾兑离震巽坎艮坤)
   */
  static deriveTrigramFromNumber(num) {
    if (!num || num < 1) num = 1;
    const idx = (num - 1) % 8;
    return PRIMORDIAL_ORDER[idx];
  }

  /**
   * 推导场景上卦（天盘）— v1.0 简化版
   * 根据场景深度和历法锚点时间自动推导
   * 
   * @param {number} depth - 场景深度（sceneId 中 '/' 的数量 + 1）
   * @param {object} anchorTime - 历法锚点时间 { origin, epoch, cycle, era }
   * @returns {object} { trigram, note }
   */
  /**
   * 从深度（层级）+ 历法锚 + 场景出生时间，推导**上卦（天盘）**
   *
   * ★TD-20261018-SCENEHEX-D5（甲案 · 雷 2026-10-18 定音「按甲走」）
   * `d≥5` 的"年"这一级，本该是**该场景的显影年**，而不是一个常量种子：
   *   · 病根：`anchorTime` 只有元/会/运/世**四级**，**没有"年"** ⇒ 早年只能拿
   *     `(origin*epoch)%60` 兜一个常量 ⇒ 88 档里 58 档深层**同卦**（现全「乾」，取对锚后全「兑」）。
   *   · 解法：吃 `bornAt`（= `Scene.birthTime`，八维**游戏内**时间 = 该场景在世界里**被赋予名字的那一刻**）。
   *   · ★`bornAt` 缺省 / `null` / 无合法 `year` ⇒ **逐字回退今日常量支** ⇒ 88 档零变化（V1 回归底线）。
   *   · ★为什么不把 `year` 塞进 `anchorTime`：那与"历法锚 = **世界**锚"混成同名异义
   *     （`会典 85 #15` 家族）⇒ 取第 3 参，语义可分。
   *
   * @param {number} depth
   * @param {object} [anchorTime] 世界锚 `{origin, epoch, cycle, era}`（元会运世）
   * @param {object|null} [bornAt] 场景出生时间八维 `{origin,epoch,cycle,era,year,month,day,hour}`
   * @returns {{trigram:string, symbol:string, element:string, primordialNumber:number, note:string}}
   */
  static deriveUpperTrigram(depth, anchorTime = {}, bornAt = null) {
    const { origin = 1, epoch = 1, cycle = 1, era = 1 } = anchorTime;

    let sourceValue;
    let levelName;

    if (depth <= 2) {
      // 深度1-2（世界/域）：会卦（L7）
      sourceValue = epoch;
      levelName = '会（L7）';
    } else if (depth === 3) {
      // 深度3（宗门）：运卦（L6）
      sourceValue = cycle;
      levelName = '运（L6）';
    } else if (depth === 4) {
      // 深度4（区域）：世卦（L5）
      sourceValue = era;
      levelName = '世（L5）';
    } else if (bornAt && Number.isFinite(Number(bornAt.year)) && Number(bornAt.year) > 0) {
      // ★深度5+：**显影年**（L4）—— 本场景在世界里被赋予名字的那一年的年序
      //   年序 = `((year-1) % 8) + 1`（1-based·交给 `deriveTrigramFromNumber` 归约）；
      //   ★与"元会运世"同构：越深的层级用越细的时间单位，年正是"具体事物"那一级。
      sourceValue = ((Number(bornAt.year) - 1) % 8) + 1;
      levelName = '年（L4·显影）';
    } else {
      // 深度5+ 且无出生年：★回退今日常量支（**逐字不变**·88 档零变化）
      // 用 origin * epoch 作为年卦种子
      sourceValue = (origin * epoch) % 60 || 1;
      levelName = '年（L4·衍生）';
    }

    const trigram = this.deriveTrigramFromNumber(sourceValue);
    const info = EIGHT_TRIGRAMS[trigram];

    return {
      trigram,
      symbol: info?.symbol || '',
      element: info?.element || '',
      primordialNumber: info?.primordialNumber || 0,
      note: `由${levelName}推导：${sourceValue} → ${trigram}${info?.symbol || ''}（${info?.element || ''}）`
    };
  }

  /**
   * 从方位推导下卦（地盘）
   * @param {string} bearing - 后天八卦方位（坎/离/震/兑/艮/巽/坤/乾 或 北/南/东/西/东北/东南/西南/西北）
   */
  static deriveLowerTrigram(bearing) {
    if (!bearing) return null;
    
    // 直接是卦名
    if (EIGHT_TRIGRAMS[bearing]) {
      const info = EIGHT_TRIGRAMS[bearing];
      return {
        trigram: bearing,
        symbol: info.symbol,
        element: info.element,
        primordialNumber: info.primordialNumber,
        note: `方位卦：${bearing}${info.symbol}（${info.element}·${info.nature}）`
      };
    }

    // 方位名称 → 卦名
    const trigramName = BEARING_TO_TRIGRAM[bearing];
    if (trigramName) {
      const info = EIGHT_TRIGRAMS[trigramName];
      return {
        trigram: trigramName,
        symbol: info.symbol,
        element: info.element,
        primordialNumber: info.primordialNumber,
        note: `后天八卦方位「${bearing}」→ ${trigramName}${info.symbol}（${info.element}·${info.nature}）`
      };
    }

    return null;
  }

  /**
   * 由上下卦推导完整卦名
   */
  static deriveHexagramName(upperTrigram, lowerTrigram) {
    if (!upperTrigram || !lowerTrigram) return null;

    const key = upperTrigram + lowerTrigram;
    const name = HEXAGRAM_LOOKUP[key];
    
    if (name) {
      const info = HEXAGRAM_TEXTS[name] || {};
      const upperInfo = EIGHT_TRIGRAMS[upperTrigram];
      const lowerInfo = EIGHT_TRIGRAMS[lowerTrigram];
      return {
        name,
        symbol: `${upperInfo?.symbol || ''}${lowerInfo?.symbol || ''}`,
        primordialNumber: info.primordialNumber || 0,
        original: info.original || '',
        shaoYongPosition: info.shaoYongPosition || '',
        upperTrigram,
        lowerTrigram
      };
    }

    // 未查到，返回组合名
    const upperInfo = EIGHT_TRIGRAMS[upperTrigram];
    const lowerInfo = EIGHT_TRIGRAMS[lowerTrigram];
    return {
      name: `${upperTrigram}${lowerTrigram}`,
      symbol: `${upperInfo?.symbol || ''}${lowerInfo?.symbol || ''}`,
      primordialNumber: 0,
      original: '',
      shaoYongPosition: '',
      upperTrigram,
      lowerTrigram
    };
  }

  /**
   * 获取完整的卦象信息（上下卦 + 卦名）
   */
  static deriveFullHexagram(depth, bearing, anchorTime = {}, bornAt = null) {
    // ★TD-20261018-SCENEHEX-D5：第 4 参 `bornAt` 原样透传（缺省 null ⇒ 行为逐字不变）。
    //   ★**不许给本函数返回值加键** —— `tests/hexengine-a-batch.test.js:202-208` 断死
    //   「成功支 8 键 / 失败支 7 键」；"年源说明"只能走 `upperNote` 文本（`deriveUpperTrigram` 里已加）。
    const upper = this.deriveUpperTrigram(depth, anchorTime, bornAt);
    const lower = this.deriveLowerTrigram(bearing);

    if (!lower) {
      return {
        upperTrigram: upper.trigram,
        lowerTrigram: '',
        name: '',
        symbol: upper.symbol,
        primordialNumber: upper.primordialNumber,
        upperNote: upper.note,
        error: '未提供有效方位，无法确定下卦'
      };
    }

    const hexagram = this.deriveHexagramName(upper.trigram, lower.trigram);

    return {
      upperTrigram: upper.trigram,
      lowerTrigram: lower.trigram,
      name: hexagram.name,
      symbol: hexagram.symbol,
      primordialNumber: hexagram.primordialNumber,
      upperNote: `${upper.note}；${lower.note}`,
      original: hexagram.original,
      shaoYongPosition: hexagram.shaoYongPosition
    };
  }

  /**
   * 获取方位选项列表（供前端下拉选择）
   */
  static getBearingOptions() {
    return [
      { value: '北', label: '北 · 坎☵（水）', trigram: '坎' },
      { value: '南', label: '南 · 离☲（火）', trigram: '离' },
      { value: '东', label: '东 · 震☳（雷）', trigram: '震' },
      { value: '西', label: '西 · 兑☱（泽）', trigram: '兑' },
      { value: '东北', label: '东北 · 艮☶（山）', trigram: '艮' },
      { value: '东南', label: '东南 · 巽☴（风）', trigram: '巽' },
      { value: '西南', label: '西南 · 坤☷（地）', trigram: '坤' },
      { value: '西北', label: '西北 · 乾☰（天）', trigram: '乾' }
    ];
  }

  /**
   * 获取六观维度定义
   */
  static getSixViewDimensions() {
    return SIX_VIEW_DIMENSIONS;
  }

  /**
   * AI 推导六观 — 将场景描述拆解为六个空间维度的描写
   * 
   * @param {string} description - 场景描述文本
   * @param {string} hexagramName - 卦名（如"雷水解"）
   * @param {object} aiSettings - AI 配置 { apiKey, apiUrl, model, temperature }
   */
  static async deriveSixViewsWithAI(description, hexagramName, aiSettings) {
    assertExternalAIAllowed('sceneHexagramDeriver.deriveSixViewsWithAI');
    const dimensions = SIX_VIEW_DIMENSIONS.map(d => `${d.yaoName}·${d.key}：${d.desc}`).join('\n');

    const prompt = `你是一位易经空间叙事专家。请根据以下场景描述和卦象，将场景的空间结构拆解为六个维度（对应六爻）。

卦象：${hexagramName || '未指定'}

六观维度定义：
${dimensions}

场景描述：
${description || '（暂无描述）'}

要求（严格遵守）：
1. 每个维度的 description 必须是具体的空间描写，禁止抽象概括
2. 描写要有画面感，包含：视觉细节、质感、光线、声音暗示
3. 六观之间要有层次递进关系（地底→地表→人境→天际→灵脉→虚空）
4. 初爻（地底）和最上爻（虚空）要形成空间张力
5. 返回纯 JSON 数组，不要 markdown 代码块

格式示例：
[{"dimension":"地底","description":"地下三尺有暗河涌动，石壁渗出冰凉的地下水汽"},{"dimension":"地表","description":"青石板路被百年苔藓染成深碧色，缝隙间生出细小的白花"}]`;

    Logger.info('[SceneHexagramDeriver] AI 六观推导请求:', hexagramName, 'model:', aiSettings.model);

    // 智能 URL 补全
    let apiUrl = (aiSettings.apiUrl || '').replace(/\/$/, '');
    if (!apiUrl.includes('/chat/completions')) {
      apiUrl += apiUrl.endsWith('/v1') ? '/chat/completions' : '/v1/chat/completions';
    }

    let response;
    try {
      response = await axios.post(apiUrl, {
        model: aiSettings.model,
        messages: [
          { role: 'system', content: '你是空间叙事专家，只返回 JSON 数组。' },
          { role: 'user', content: prompt }
        ],
        temperature: aiSettings.temperature || 0.7,
        max_tokens: aiSettings.maxTokens || 2000,
        stream: false
      }, {
        headers: {
          Authorization: `Bearer ${aiSettings.apiKey}`,
          'Content-Type': 'application/json'
        },
        timeout: 60000,
        responseType: 'json'
      });
    } catch (apiErr) {
      const status = apiErr.response?.status;
      const msg = apiErr.code === 'ERR_BAD_RESPONSE'
        ? `AI API 响应异常（流中断）：模型 "${aiSettings.model}" 可能不正确`
        : status === 404
        ? `AI API 返回 404：模型 "${aiSettings.model}" 不存在`
        : status === 401 || status === 403
        ? `AI API 鉴权失败 (${status})：请检查 API Key`
        : status === 429
        ? `AI API 限流 (429)：请稍后重试`
        : apiErr.code === 'ECONNREFUSED' || apiErr.code === 'ENOTFOUND'
        ? `无法连接到 AI API：${apiUrl}`
        : `AI API 调用失败 (${status || apiErr.code || '网络错误'})：${apiErr.message}`;
      Logger.error('[SceneHexagramDeriver] AI API 错误:', msg);
      throw new Error(msg);
    }

    const content = response.data.choices[0].message.content;
    const cleaned = content.replace(/```json\s*|```\s*/g, '').trim();
    let views;
    try {
      views = JSON.parse(cleaned);
      if (!Array.isArray(views)) throw new Error('返回不是数组');
    } catch (parseErr) {
      Logger.warn('[SceneHexagramDeriver] JSON 解析失败，尝试修复:', parseErr.message);
      const arrMatch = cleaned.match(/\[[\s\S]*\]/);
      if (arrMatch) views = JSON.parse(arrMatch[0]);
      else throw new Error('无法从 AI 响应中提取 JSON 数组');
    }

    // 标准化结果，确保6个维度都有
    const result = [];
    for (const dim of SIX_VIEW_DIMENSIONS) {
      const found = views.find(v => v.dimension === dim.key);
      if (found) {
        result.push({
          dimension: dim.key,
          description: found.description || ''
        });
      } else {
        result.push({
          dimension: dim.key,
          description: ''
        });
      }
    }

    Logger.info('[SceneHexagramDeriver] AI 六观推导完成:', result.length, '观');
    return result;
  }
}

module.exports = SceneHexagramDeriver;
