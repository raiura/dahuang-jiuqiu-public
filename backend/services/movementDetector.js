const Logger = require('../utils/logger');
const SceneTopologyService = require('./sceneTopologyService');
const SceneNameResolver = require('./sceneNameResolver');

/**
 * MovementDetector - 移动意图检测与移动模式判定
 * 职责：
 *   - 检测玩家输入中的移动意图（规则驱动，零 AI 成本）
 *   - 判定是否进入移动模式（凝缩态 vs 流动态/变爻态）
 *   - 跨卦位移必然展开；同卦位移需空间锚点 + 冷层共振才升级
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * ★★LEGACY（2026-09-24 主会话补标）——**生产零调用·保留待用·请勿当作现役模块读**
 *
 * **为什么加这段**：本模块自 2026-06-14 作为「移动辰珠 MVP」感知层第 1 位建成以来
 * **从未接入生产**（全仓 `require` 零命中，唯一引用在 `tests/fission-movement-linkage.unit.test.js:18`）。
 * 雷 2026-09-20 追问「这个是做什么用的，这个函数」⇒ **定音「可以保留先标记，后续很可能会用上别的地方」
 * （= 采「乙 标注 LEGACY·保留」，不删代码）**，见 `docs/运志/TD-20260920-MOVEMENT-CHAIN_P0阶段二判定与定音请求.md:113`。
 * 但那四项落地动作（①本文件加 LEGACY 标记 ②`DS-2026-0722-MOVEMENT-BEAD` 封存状态收口
 * ③`会典 56` 第 1 层改述 ④不删代码）**直到 2026-09-24 才由主会话补做（就是本次）**。
 *
 * **为什么保留而不删**（雷的原话「后续很可能会用上别的地方」）：
 *   `detectIntent` 的 **12 条直接正则 + 9 条间接正则**（本文件 `directPatterns` / `indirectPatterns`）
 *   是一套现成的**中文移动意图解析底座** —— 若产品上仍要「玩家打字说去哪就去哪」，它是唯一的现成件。
 *
 * **★复活前必须先仲裁一处判据分裂**（否则复活即带回旧语义）：
 *   `decideMovementMode` 判「同卦 / 跨卦」用的是**卦象比较**；
 *   而它的继任者 `breathController.determineBreathType` 判的是**爻变次数**。
 *   ⇒ 两处对"这次移动要不要展开叙事"给出不同答案，复活前须先定谁为准。
 *
 * **★注意 `generateCondensedTransition` 的 `timeCost`**：它用 `Math.min(timeCost - 1, …)` 选模板，
 *   但那几条规定了 4 条固定模板 —— 而模板面 `adjacentScenes[].transitionText` **549 条全空**
 *   （见 `docs/运志/INV-20260924-SCENEMAP-BEDROCK_场景地图作为基底_暗渠探查与依赖关系.md` 发现 6/7）
 *   ⇒ ★**它是"保留"而非"可立即复活"的又一条理由**。
 *   ★另：`generateCondensedTransition` 内**硬编码 `timeCost: 1`**，与地图渠"处处一辰"同源。
 *
 * ★★**行号引用守则（本块自身踩过的坑）**：本 LEGACY 块插在文件头 ⇒ **它下面的所有行号整体后移**。
 *   故本块**只按符号名引用，不写同一文件内的行号** —— 避免"注释一加，注释里的行号全错"（判例 ②-3 同族）。
 * ═══════════════════════════════════════════════════════════════════════════
 */
class MovementDetector {

  /**
   * 移动意图检测（规则驱动，零 AI 成本）
   * @param {String} playerInput - 玩家输入文本
   * @param {Object} context - 上下文 { currentScene, scenes }
   * @returns {Object} { isMovement: Boolean, targetScene: String|null, confidence: Number, matchType: String }
   */
  static detectIntent(playerInput, context = {}) {
    if (!playerInput) return { isMovement: false, targetScene: null, confidence: 0 };

    const input = playerInput.trim();

    const directPatterns = [
      /去(.+)/, /前往(.+)/, /到(.+)/, /去(.+?)(?:看看|瞧瞧|一趟)?/,
      /离开这里/, /走/, /出发/, /去(.+?)(?:处|里|边|上)?/,
      /go to (.+)/i, /head to (.+)/i, /leave here/i, /go (.+)/i
    ];

    const indirectPatterns = [
      /(.+)在哪/, /(.+)怎么走/, /(.+)远不远/,
      /想去(.+)/, /应该去(.+)/, /(.+)在.*?哪里/,
      /where is (.+)/i, /how to get to (.+)/i, /(.+) is where/i
    ];

    // 直接匹配
    for (const pattern of directPatterns) {
      const match = input.match(pattern);
      if (match) {
        const target = match[1] ? match[1].trim() : null;
        const resolvedScene = this._resolveTargetScene(target, context);
        return {
          isMovement: true,
          targetScene: resolvedScene,
          confidence: 0.9,
          matchType: 'direct'
        };
      }
    }

    // 间接匹配
    for (const pattern of indirectPatterns) {
      const match = input.match(pattern);
      if (match) {
        const target = match[1] ? match[1].trim() : null;
        const resolvedScene = this._resolveTargetScene(target, context);
        return {
          isMovement: true,
          targetScene: resolvedScene,
          confidence: 0.6,
          matchType: 'indirect'
        };
      }
    }

    return { isMovement: false, targetScene: null, confidence: 0, matchType: null };
  }

  /**
   * 判定是否进入移动模式
   * 核心逻辑：
   *   - 跨卦位移 → 必然展开（流动态/变爻态）
   *   - 同卦位移 + 经过空间锚点 + 冷层共振 → 升级为流动态
   *   - 同卦位移 + 无锚点/无共振 → 凝缩态（1息，不走移动模式）
   *
   * @param {Object} params - { fromScene, toScene, playerId, gameId, saveId }
   * @returns {Object} { mode: 'movement'|'dialogue', type: 'condensed'|'flow'|'yao', reason: String }
   */
  static async decideMovementMode({ fromScene, toScene, playerId, gameId, saveId }) {
    if (!fromScene || !toScene) {
      return { mode: 'dialogue', type: 'condensed', reason: '场景缺失' };
    }
    if (fromScene === toScene) {
      return { mode: 'dialogue', type: 'condensed', reason: '同场景' };
    }

    try {
      // 1. 获取起止场景卦象
      const startHex = await SceneTopologyService.getSceneHexagram(fromScene, gameId);
      const endHex = await SceneTopologyService.getSceneHexagram(toScene, gameId);

      const startHexName = startHex?.name || '';
      const endHexName = endHex?.name || '';

      // 2. 跨卦位移 → 必然展开
      if (startHexName && endHexName && startHexName !== endHexName) {
        return { mode: 'movement', type: 'flow', reason: '跨卦位移' };
      }

      // 3. 同卦位移：检查路径是否经过空间锚点 + 冷层共振
      // MVP 阶段：空间锚点降级为"路径是否经过特定场景"
      // 冷层共振降级为"路径 timeCost > 1 或经过中间场景"
      const pathResult = await SceneTopologyService.getPath(fromScene, toScene, { maxDepth: 3, gameId });
      const edge = await SceneTopologyService.getEdge(fromScene, toScene, gameId);

      const hasAnchor = pathResult && pathResult.path.length > 2; // 路径经过中间场景
      const hasResonance = edge && edge.timeCost > 1; // 耗时较长

      if (hasAnchor || hasResonance) {
        return { mode: 'movement', type: 'flow', reason: '同卦但空间锚点或冷层共振' };
      }

      // 4. 无意义日常移动 → 凝缩态，不走移动模式
      return { mode: 'dialogue', type: 'condensed', reason: '同卦短距离无锚点' };

    } catch (e) {
      Logger.warn('[MovementDetector] 移动模式判定失败:', e.message);
      // 降级：默认凝缩态
      return { mode: 'dialogue', type: 'condensed', reason: '判定失败降级' };
    }
  }

  /**
   * 凝缩态快速过渡生成
   * 1息移动不走移动模式，普通对话模式生成过渡文本 + 场景切换
   *
   * @param {Object} params - { fromScene, toScene, timeCost }
   * @returns {Object} { text: String, timeCost: Number }
   */
  static generateCondensedTransition({ fromScene, toScene, timeCost = 1, gameId = null }) {
    // GW-013 工序4：展示名走 SceneNameResolver 同步缓存（冷缓存回退「此处/彼处」，拼音永不进文案）
    const fromName = fromScene ? SceneNameResolver.resolveSync(gameId, fromScene) : '此处';
    const toName = toScene ? SceneNameResolver.resolveSync(gameId, toScene) : '彼处';

    const templates = [
      `你从${fromName}出发，瞬息间已至${toName}。`,
      `离开${fromName}，不多时便到了${toName}。`,
      `一转身，${fromName}的灯火已在身后，${toName}的轮廓在前方显影。`,
      `从${fromName}到${toName}，不过是几步路的距离。`
    ];

    // 根据 timeCost 选择模板：timeCost=1 用简短模板，>1 用稍长模板
    const index = Math.min(timeCost - 1, templates.length - 1);
    return {
      text: templates[index] || templates[0],
      timeCost: 1
    };
  }

  // ═══════════════════════════════════════════════════════════
  // 辅助方法
  // ═══════════════════════════════════════════════════════════

  /**
   * 将目标名称解析为场景 ID
   * MVP 阶段：简单匹配场景名称或 sceneId
   */
  static _resolveTargetScene(targetName, context = {}) {
    if (!targetName) return null;

    const { scenes = [] } = context;

    // 1. 精确匹配 sceneId
    const exactMatch = scenes.find(s => s.sceneId === targetName);
    if (exactMatch) return exactMatch.sceneId;

    // 2. 模糊匹配场景名称
    const nameMatch = scenes.find(s =>
      s.sceneName && s.sceneName.includes(targetName)
    );
    if (nameMatch) return nameMatch.sceneId;

    // 3. 反向：targetName 包含场景名
    const reverseMatch = scenes.find(s =>
      s.sceneName && targetName.includes(s.sceneName)
    );
    if (reverseMatch) return reverseMatch.sceneId;

    return null; // 无法解析，由调用方进一步处理
  }
}

module.exports = MovementDetector;
