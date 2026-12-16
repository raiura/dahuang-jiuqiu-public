const Logger = require('../utils/logger');
const { Scene } = require('../models');
const SceneHexagramDeriver = require('./sceneHexagramDeriver');
const ModelProvider = require('./modelProvider');

/**
 * SceneFissionService - 卦象裂变服务
 * 定位：从父级场景六观中选中一爻，自动生成子场景数据
 */
class SceneFissionService {

  /**
   * 执行裂变：从父场景生成子场景
   */
  static async fission(parentId, options) {
    const parent = await Scene.findById(parentId);
    if (!parent) throw new Error('父场景不存在');
    if (parent.isCutoff) throw new Error('此场景已设为终止层，不可裂变');

    const {
      parentYao, sceneId, sceneName, bearing, functionDesc = '',
      deriveHexagram = true, deriveViews = true, isCutoff = null,
      aiConfig = null   // ★AICFG-G1（D2'-4a）：可选用户级 AI 配置，透传到六观推导的 condense
    } = options;

    // 校验
    if (!Number.isInteger(parentYao) || parentYao < 0 || parentYao > 5) throw new Error('父爻必须是 0~5 的整数'); // W-B-0b R10（B-19）：拒绝 undefined/NaN/小数
    // GW-013 工序3 创建质量门：裂变场景同样过格式+占位名校验（落库即 immutable）
    if (!/^[a-z0-9_]+(\/[a-z0-9_]+)*$/.test(sceneId || '')) {
      throw new Error('场景ID只允许小写字母/数字/下划线/斜杠分段（落库后不可更改）');
    }
    // W-B-0b R10（B-18）：sceneId 必须挂在父级之下——树与边同源（sceneId 前缀 ⇔ parentRef 指向一致）
    if (!sceneId || !sceneId.startsWith(parent.sceneId + '/')) {
      throw new Error(`裂变子场景 sceneId 必须以父级前缀「${parent.sceneId}/」开头`);
    }
    const lastSeg = sceneId.split('/').pop();
    if (['new_scene', 'untitled', 'scene', 'default'].includes(lastSeg)) {
      throw new Error(`占位名「${lastSeg}」禁止落库——请用拼音建议或手动命名`);
    }
    const existing = await Scene.findOne({ gameId: parent.gameId, sceneId });
    if (existing) throw new Error('场景ID已存在');

    // 1. 推导子级上卦：从父级 sixViews[parentYao] 提取气质
    const parentView = parent.sixViews?.[parentYao];
    const upperTrigram = deriveHexagram
      ? this._deriveUpperFromParentView(parentView, parent.hexagram)
      : (parent.hexagram?.upperTrigram || '坎');

    // 2. 推导子级下卦：从方位
    const lowerResult = SceneHexagramDeriver.deriveLowerTrigram(bearing);
    const lowerTrigram = lowerResult?.trigram || '坎';

    // 3. 组合完整卦象
    const hexagram = deriveHexagram
      ? SceneHexagramDeriver.deriveHexagramName(upperTrigram, lowerTrigram)
      : { name: '', upperTrigram, lowerTrigram, symbol: '', primordialNumber: 0 };

    // 深度自动推导（父场景 depth + 1，已由 pre-save 保证）
    const depth = (parent.depth || 0) + 1;
    // ★★TD-20261116-SM5-DEPTHTABLE 甲轻量哨（雷裁·WATCH-20261116-SM5 面③）：裂变产出 depth≥7 ⇒
    //   落一行 warn（**不挡**——世界观未定 d7 前不焊死（丙案上限闸候裁）·与 `:420` cfgMissing 同族
    //   「warn 不阻塞」）；表外场景今天=0·此哨在加深通道（API 显式 isCutoff:false）显形时留证。
    if (depth >= 7) {
      Logger.warn(`[SceneFissionService] ★裂变产出 depth=${depth}（表外·六层表未覆盖·世界观未定 d7·warn 不挡）: ${parent.sceneId} → ${sceneId}`);
    }

    // 5. 推导六观（可选）
    let sixViews = [];
    if (deriveViews) {
      try {
        sixViews = await this._deriveViewsByFission(
          parentView?.description,
          functionDesc,
          hexagram.name,
          parent.hexagram?.name,
          aiConfig   // ★AICFG-G1（D2'-4a）：null ⇒ condense 不带 aiConfig 键（行为同前）
        );
      } catch (e) {
        Logger.warn('[SceneFissionService] AI 六观推导失败，使用空六观:', e.message);
      }
    }

    // 6. 终止层判定
    const finalIsCutoff = isCutoff != null ? isCutoff : (depth >= 5);

    // 7. 建议坐标
    const { x, y } = this._suggestChildCoords(parent, parentYao);

    // 8. 创建子场景
    const child = await Scene.create({
      gameId: parent.gameId,
      sceneId,
      parentRef: parent.sceneId, // W-B-0b R10（B-18）：显式挂父——树指向从此权威（pre-save 尊重显式值，且与 B-05 前缀校验互证）
      sceneName,
      x, y,
      hexagram: {
        upperTrigram: hexagram.upperTrigram || upperTrigram,
        lowerTrigram: hexagram.lowerTrigram || lowerTrigram,
        name: hexagram.name || '',
        symbol: hexagram.symbol || '',
        primordialNumber: hexagram.primordialNumber || 0,
        upperNote: `由父级${parent.hexagram?.name || ''}·${['初爻','二爻','三爻','四爻','五爻','上爻'][parentYao]}裂变：${upperTrigram}（${this._getTrigramElement(upperTrigram)}）；方位「${bearing}」→ ${lowerTrigram}（${this._getTrigramElement(lowerTrigram)}）`
      },
      sixViews,
      parentYao,
      bearing,
      isCutoff: finalIsCutoff,
      accessMode: 'open',
      adjacentScenes: [{
        sceneId: parent.sceneId,
        direction: this._reverseBearing(bearing),
        directionName: this._reverseBearingName(bearing),
        distance: '近',
        transitionText: `从${sceneName}返回${parent.sceneName}`,
        timeCost: 1,
        lineType: 'solid'
      }]
    });

    // 9. 更新父场景 adjacentScenes（双向连接）
    await this._addParentConnection(parent, child, bearing);

    Logger.info(`[SceneFissionService] 裂变成功: ${parent.sceneName} [${['初爻','二爻','三爻','四爻','五爻','上爻'][parentYao]}] → ${sceneName} (${hexagram.name || '未命名'})`);
    return child;
  }

  /**
   * 预览裂变结果（不创建）
   */
  static async preview(parentId, options) {
    const parent = await Scene.findById(parentId);
    if (!parent) throw new Error('父场景不存在');

    const parentView = parent.sixViews?.[options.parentYao];
    const upperTrigram = this._deriveUpperFromParentView(parentView, parent.hexagram);
    const lowerResult = SceneHexagramDeriver.deriveLowerTrigram(options.bearing);
    const lowerTrigram = lowerResult?.trigram || '坎';
    const hexagram = SceneHexagramDeriver.deriveHexagramName(upperTrigram, lowerTrigram);

    let sixViews = [];
    if (options.deriveViews) {
      try {
        sixViews = await this._deriveViewsByFission(
          parentView?.description,
          options.functionDesc || '',
          hexagram.name,
          parent.hexagram?.name,
          options.aiConfig || null   // ★AICFG-G1（D2'-4a·preview 支）：同 fission 口径
        );
      } catch (e) {
        Logger.warn('[SceneFissionService] 预览六观推导失败:', e.message);
      }
    }

    return {
      hexagram,
      sixViews,
      depth: (parent.depth || 0) + 1,
      isCutoff: (parent.depth || 0) + 1 >= 5
    };
  }

  // ═══════════════════════════════════════════════════════════
  // 辅助方法
  // ═══════════════════════════════════════════════════════════

  static _deriveUpperFromParentView(parentView, parentHexagram) {
    const desc = parentView?.description || '';
    const keywordMap = {
      '水|河|海|冰|寒|渊|潮|润|冷|冻|霜|雪': '坎',
      '火|炎|光|热|阳|煌|灼|烬|温|暖|赤|红': '离',
      '山|石|岩|壁|坚|固|岭|峰|崖|峭|陵|岳': '艮',
      '风|气|云|雾|烟|岚|飘|荡|流|吹|翔|羽': '巽',
      '雷|电|震|动|鸣|响|霆|霹|轰|击|声|音': '震',
      '泽|湖|沼|潭|洼|池|泊|淀|湿|润|溪|涧': '兑',
      '天|穹|空|宇|乾|阳|明|朗|高|远|上|升': '乾',
      '地|土|坤|壤|泥|尘|沙|原|田|野|沃|厚': '坤'
    };
    for (const [pattern, trigram] of Object.entries(keywordMap)) {
      if (new RegExp(pattern).test(desc)) return trigram;
    }
    return parentHexagram?.upperTrigram || '坎';
  }

  static async _deriveViewsByFission(parentYaoDesc, functionDesc, hexagramName, parentHexagramName, aiConfig = null) {
    const prompt = `你是一位易经空间叙事专家。请执行「语义裂变」：

父级爻辞（一句话）：${parentYaoDesc || '（未提供）'}
本层功能定位：${functionDesc || '（未提供）'}
子级卦象：${hexagramName || '未指定'}
父级卦象：${parentHexagramName || '未指定'}

要求：
1. 将父级爻辞的「核心意象」向下细化一层，不是复制，是裂变
2. 初爻要比父级更"深"、更"根"；上爻要比父级更"远"、更"虚"
3. 六观之间要有层次递进，形成空间张力
4. 返回纯 JSON 数组，不要 markdown 代码块

格式：[{"dimension":"地底","description":"..."}, {"dimension":"地表","description":"..."}, {"dimension":"人境","description":"..."}, {"dimension":"天际","description":"..."}, {"dimension":"灵脉","description":"..."}, {"dimension":"虚空","description":"..."}]`;

    try {
      // ★AICFG-G1（D2'-4a）：有用户级配置才带 aiConfig 键；无 ⇒ options 与改前逐字同形（落 env）
      const result = await ModelProvider.condense(prompt, { maxTokens: 800, temperature: 0.7, ...(aiConfig ? { aiConfig } : {}) });
      // 解析 JSON
      const jsonMatch = result.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        return JSON.parse(jsonMatch[0]);
      }
      return [];
    } catch (e) {
      Logger.warn('[SceneFissionService] AI 六观推导失败:', e.message);
      return [];
    }
  }

  static _suggestChildCoords(parent, parentYao) {
    const baseX = parent.x || 0;
    const baseY = parent.y || 0;
    const angle = (parentYao * 60) * Math.PI / 180; // 60° 间隔扇形分布
    const distance = 150;
    return {
      x: Math.round(baseX + distance * Math.cos(angle)),
      y: Math.round(baseY + distance * Math.sin(angle))
    };
  }

  static async _addParentConnection(parent, child, bearing) {
    const newEdge = {
      sceneId: child.sceneId,
      direction: bearing,
      directionName: bearing,
      distance: '近',
      transitionText: `从${parent.sceneName}前往${child.sceneName}`,
      timeCost: 1,
      lineType: 'solid'
    };

    // 避免重复添加
    const exists = parent.adjacentScenes?.some(a => a.sceneId === child.sceneId);
    if (!exists) {
      parent.adjacentScenes = parent.adjacentScenes || [];
      parent.adjacentScenes.push(newEdge);
      await parent.save();
    }
  }

  static _reverseBearing(bearing) {
    const map = { '北': '南', '南': '北', '东': '西', '西': '东', '东北': '西南', '西南': '东北', '东南': '西北', '西北': '东南' };
    return map[bearing] || '南';
  }

  static _reverseBearingName(bearing) {
    return this._reverseBearing(bearing);
  }

  static _getTrigramElement(trigram) {
    const map = { '乾': '天', '坤': '地', '震': '雷', '巽': '风', '坎': '水', '离': '火', '艮': '山', '兑': '泽' };
    return map[trigram] || '';
  }
}

module.exports = SceneFissionService;
