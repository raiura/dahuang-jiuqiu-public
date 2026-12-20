const nayiaEngine = require('./nayiaEngine');
const celestialEngine = require('./celestialEngine');
const xiangshuField = require('./xiangshuField');
const Logger = require('../utils/logger');
const { getEffectiveHexagram } = require('./dialoguePromptBuilder');
const HoutianStateEngine = require('./houtianStateEngine');

/**
 * YaoProfileBuilder —— yaoProfile 统一构建器（Task-1.4）
 *
 * 职责：收敛所有 yaoProfile 的构建逻辑，替代散落在各服务中的硬编码片段。
 * 所有 ChronicleV2 文档写入时，通过 Builder 生成 yaoProfile，确保结构完整且一致。
 */
class YaoProfileBuilder {
  /**
   * 创建空的、带正确 contextHint 的 yaoProfile
   * @param {String} ownerType - 'player'|'character'|'playerCharacter'|'scene'|'object'|'world'|'faction'
   * @returns {Object}
   */
  static createEmpty(ownerType) {
    const contextHintMap = {
      'player': 'character',
      'character': 'character',
      // TD-PLAYERGUARD2 P2-1（2026-09-12 小地道）：玩家角色的过去与 NPC 同构（D1 定音新增 enum 值）
      //   ⇒ contextHint 同落 'character'（不落 'generic'；与 chronicle-v2.js `_OWNER_TYPE_TO_CONTEXT_HINT` 同源）
      'playerCharacter': 'character',
      'scene': 'scene',
      'object': 'object',
      'world': 'world',
      'faction': 'faction'
    };
    return {
      hexagram: '',
      yaoArray: [0, 0, 0, 0, 0, 0],
      yaoOffsets: [],
      trajectory: [],
      wuxing: {
        // I1 canonical 卦宫五行；baseElement 是 legacy（旧义=上卦/空），勿混。
        palaceElement: '',
        baseElement: '',
        lines: Array.from({ length: 6 }, (_, i) => ({
          lineIndex: i,
          element: '',
          strengthLevel: 'neutral',
          monthBaseline: 0.0,
          dayBaseline: 0.0,
          celestialOverride: false,
          celestialModifier: ''
        }))
      },
      nayia: {
        mapId: '',
        lines: Array.from({ length: 6 }, (_, i) => ({
          lineIndex: i,
          stemBranch: '',
          relationType: '',
          isHost: false,
          isGuest: false
        }))
      },
      contextHint: contextHintMap[ownerType] || 'generic',
      prophecyHint: '',
      karmicWeight: 0
    };
  }

  /**
   * 从角色数据构建完整 yaoProfile
   *
   * 向后兼容：保留 PromptAssembler 消费需要的额外字段（characterId / symbol / hostLine / guestLine）。
   * 同时确保 chronicle-v2 Schema 所需的所有字段均存在。
   *
   * @param {Object} character - character.js 文档或简化对象
   * @param {Object} options - { charState, hexName, sceneHexagram, celestialOverride, nayiaData, gameTime }
   *   gameTime 可选（I2）：显式皇极历时间（hour=0..11），只用来产 seasonStrength 快照；不传不读系统钟。
   * @returns {Object}
   */
  static fromCharacter(character, options = {}) {
    const profile = this.createEmpty('character');
    if (!character) return profile;

    // 向后兼容：保留 PromptAssembler 需要的额外字段
    profile.characterId = character._id?.toString?.() || character.characterId || '';

    // 卦名优先级：此刻滑动卦(nameFromLines) > options.hexName > charState.acquiredHexagram.name > getEffectiveHexagram(character) > '坎'
    let hexName = '';
    const mbLines = options.charState?.houtian?.manifestationBaseline?.lines;
    if (Array.isArray(mbLines) && mbLines.length === 6) {
      hexName = HoutianStateEngine.nameFromLines(mbLines) || '';
    }
    if (!hexName) hexName = options.hexName || '';
    if (!hexName && options.charState?.acquiredHexagram?.name) {
      hexName = options.charState.acquiredHexagram.name;
    }
    if (!hexName) {
      hexName = getEffectiveHexagram(character) || '';
    }
    // I2b-OLDBUG4：缺卦不再写 '坎'（那会把缺值洗成真坎+水+时令）。留空 + 上下文默认，由读侧 missing 显名。
    // 旧库若已有 hexagramFallback:true 的珠，xiangshuField 仍按旧标记挡假坎（兼容读）。
    // ★不出早退：动爻偏移（charState.yaoHistory / acquired.yaoOffsets）不依赖 hex，无卦也须保留。
    profile.hexagram = hexName;

    // P-1 本命卦先天快照（三轨分离·P-1 快照写侧改造）：读 character.congenital.hexagram.name 本命卦（基础层·八定永不改），
    // 用 HoutianStateEngine.congenitalLines（本命卦六爻 0/1 基线）+ nayiaEngine.deriveHexagram 兜底，建
    // birthSnapshot{yaoArray, yaoOffsets:[], lines(阴/阳), version, at}——作为该珠"彼时快照"比对锚点。
    const congenitalHex = character?.congenital?.hexagram?.name;
    if (congenitalHex) {
      try {
        const congLines = HoutianStateEngine.congenitalLines(congenitalHex);
        const congYaoArray = congLines
          ? congLines
          : (nayiaEngine.deriveHexagram(congenitalHex)?.lines?.map(l => l.value ?? 0) || []);
        profile.birthSnapshot = {
          yaoArray: congYaoArray,
          yaoOffsets: [],
          lines: congYaoArray.map(v => (v === 1 ? '阳' : '阴')),
          version: 1,
          at: character?.mingPan?.birthTime ?? null   // at=出生时刻（mingPan.birthTime·统一·与 qianlongService 一致）
        };
      } catch (e) {
        Logger.warn('[YaoProfileBuilder.fromCharacter] birthSnapshot 构建失败:', e.message);
      }
    }

    if (hexName) try {
      const hexResult = nayiaEngine.deriveHexagram(hexName);
      if (hexResult) {
        const upperSym = hexResult.trigrams?.upper?.symbol || '';
        const lowerSym = hexResult.trigrams?.lower?.symbol || '';
        profile.symbol = upperSym + lowerSym;
        profile.hostLine = hexResult.hostLine ?? -1;
        profile.guestLine = hexResult.guestLine ?? -1;

        profile.wuxing.baseElement = hexResult.element || '';
        profile.wuxing.palaceElement = hexResult.palaceElement || '';
        if (options.gameTime) {
          const seasonStrength = xiangshuField.seasonStrengthOf(options.gameTime, hexResult.palaceElement);
          if (seasonStrength) profile.wuxing.seasonStrength = seasonStrength;
        }
        if (Array.isArray(hexResult.lines) && hexResult.lines.length === 6) {
          profile.yaoArray = hexResult.lines.map(l => l.value ?? 0);
          profile.wuxing.lines = hexResult.lines.map((l, i) => ({
            lineIndex: i,
            element: l.element || '',
            strengthLevel: 'neutral',
            monthBaseline: 0.5,
            dayBaseline: 0.5
          }));
        profile.nayia.mapId = hexResult.hexagram || hexName || '';
          profile.nayia.lines = hexResult.lines.map((l, i) => ({
            lineIndex: i,
            stemBranch: l.stemBranch || '',
            relationType: l.relation || '',
            isHost: i === (hexResult.hostLine ?? -1),
            isGuest: i === (hexResult.guestLine ?? -1)
          }));
        }
      }
    } catch (e) {
      Logger.warn('[YaoProfileBuilder.fromCharacter] nayiaEngine 推导失败:', e.message);
    }

    // 动爻偏移
    if (options.charState?.yaoHistory?.length > 0) {
      const lastChange = options.charState.yaoHistory[options.charState.yaoHistory.length - 1];
      // TD-YAOCHAIN-P0（2026-08-20 雷定音「改读者一行」）：写方写 changedYao 数组（观测台/夹具/会典40 已对齐），
      // 此处旧读 .position 全库零写入者——改读 changedYao[0]，position 作 legacy 兜底
      const pos = Array.isArray(lastChange?.changedYao) ? lastChange.changedYao[0] : lastChange?.position;
      if (pos !== undefined && pos !== null) {
        profile.yaoOffsets = [pos];
      }
    } else if (character.acquired?.yaoOffsets && Object.keys(character.acquired.yaoOffsets).length > 0) {
      // TD-YAOCHAIN-P3（2026-08-21）下线注记：acquired.yaoOffsets 全仓零写入者（死字段，Y-P2 已迁 houtian.yaoDrift），
      // 此 legacy 兜底分支保留仅防旧档内存对象，勿新增写方
      profile.yaoOffsets = Object.keys(character.acquired.yaoOffsets).map(Number);
    }

    profile.contextHint = 'character';
    return profile;
  }

  /**
   * 从场景数据构建 yaoProfile
   * @param {Object} scene - SceneModel 对象
   * @param {Object} options
   * @returns {Object}
   */
  static fromScene(scene, options = {}) {
    const profile = this.createEmpty('scene');
    if (!scene || !scene.hexagram || !scene.hexagram.name) {
      return profile;
    }

    try {
      const nayiaResult = nayiaEngine.deriveHexagram(scene.hexagram.name);
      if (!nayiaResult || !nayiaResult.lines) {
        return profile;
      }

      const yaoArray = nayiaResult.lines.map(l => l.value);
      const hostLine = nayiaResult.hostLine ?? -1;
      const guestLine = nayiaResult.guestLine ?? -1;

      profile.hexagram = scene.hexagram.name;
      profile.yaoArray = yaoArray;
      // TD-P8D：场景场域爻位坐标（23号文档 §5.1）——场景 depth 映射场域维度，
      // 替换无动爻占位 [0×6]，作为场景参与爻位共振的坐标
      // 0=地底/根基 1=地表/入口 2=人境/活动 3=天际/气运 4=灵脉/能量 5=虚空/边界
      const scenePath = require('../utils/scenePath');
      const FIELD_POSITION_MAP = { 0: 0, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5 };
      const sceneDepth = scenePath.getSceneDepth(scene);
      const fieldPosition = FIELD_POSITION_MAP[sceneDepth] ?? 2;
      profile.yaoOffsets = [fieldPosition];
      profile.trajectory = [];
      profile.wuxing = {
        baseElement: nayiaResult.trigrams?.upper?.element || '',
        palaceElement: nayiaResult.palaceElement || '',
        lines: nayiaResult.lines.map((l, i) => ({
          lineIndex: i,
          element: l.element || '',
          strengthLevel: 'neutral',
          monthBaseline: 0.5,
          dayBaseline: 0.5
        }))
      };
      profile.nayia = {
        mapId: scene.hexagram.name,
        lines: nayiaResult.lines.map((l, i) => ({
          lineIndex: i,
          stemBranch: l.stemBranch || '',
          relationType: l.relation || '',
          // I2-OLDBUG-A：deriveHexagram.lines 不保证带 lineIndex；此处用 map 的 i 对齐。
          isHost: i === hostLine,
          isGuest: i === guestLine
        }))
      };
      profile.contextHint = 'scene';
    } catch (err) {
      Logger.warn('[YaoProfileBuilder.fromScene] 构建失败:', err.message);
    }

    return profile;
  }

  /**
   * 从应物数据构建 yaoProfile（当前为简化实现，预留扩展）
   * @param {Object} object - object.js 文档或简化对象
   * @param {Object} options
   * @returns {Object}
   */
  static fromObject(object, options = {}) {
    const profile = this.createEmpty('object');
    if (!object) return profile;

    // 若应物有先天卦象，尝试推导
    if (object.congenital?.hexagram?.name || object.hexagram?.name) {
      const hexName = object.congenital?.hexagram?.name || object.hexagram?.name;
      try {
        const hexResult = nayiaEngine.deriveHexagram(hexName);
        if (hexResult && hexResult.lines) {
          profile.hexagram = hexName;
          profile.yaoArray = hexResult.lines.map(l => l.value ?? 0);
          profile.wuxing.baseElement = hexResult.element || '';
          profile.wuxing.palaceElement = hexResult.palaceElement || '';
          profile.wuxing.lines = hexResult.lines.map((l, i) => ({
            lineIndex: i,
            element: l.element || '',
            strengthLevel: 'neutral',
            monthBaseline: 0.5,
            dayBaseline: 0.5
          }));
          profile.nayia.mapId = hexResult.hexagram || hexName || '';
          profile.nayia.lines = hexResult.lines.map((l, i) => ({
            lineIndex: i,
            stemBranch: l.stemBranch || '',
            relationType: l.relation || '',
            isHost: i === (hexResult.hostLine ?? -1),
            isGuest: i === (hexResult.guestLine ?? -1)
          }));
        }
      } catch (e) {
        Logger.warn('[YaoProfileBuilder.fromObject] 推导失败:', e.message);
      }
    }

    profile.contextHint = 'object';
    return profile;
  }

  /**
   * 从世界状态构建 yaoProfile（预留扩展）
   * @param {Object} worldState
   * @param {Object} options - { hexName }
   * @returns {Object}
   */
  static fromWorld(worldState, options = {}) {
    const profile = this.createEmpty('world');
    
    // 从 celestial 数据推导卦象
    const hexName = options.hexName 
      || worldState?.celestial?.composite?.hexagram 
      || worldState?.celestial?.layers?.day?.hex 
      || '';
    
    if (hexName) {
      try {
        const hexResult = nayiaEngine.deriveHexagram(hexName);
        if (hexResult && hexResult.lines) {
          profile.hexagram = hexName;
          profile.yaoArray = hexResult.lines.map(l => l.value ?? 0);
          // TD-P8D：世界珠子 position 语义——0=地脉动摇（常态），5=天道规则变化（灾变）
          const isCataclysm = options.isCataclysm ?? worldState?.isCataclysm ?? false;
          profile.yaoOffsets = [isCataclysm ? 5 : 0];
          profile.wuxing.baseElement = hexResult.element || '';
          profile.wuxing.palaceElement = hexResult.palaceElement || '';
          profile.wuxing.lines = hexResult.lines.map((l, i) => ({
            lineIndex: i,
            element: l.element || '',
            strengthLevel: 'neutral',
            monthBaseline: 0.5,
            dayBaseline: 0.5
          }));
          profile.nayia.mapId = hexResult.hexagram || hexName || '';
          profile.nayia.lines = hexResult.lines.map((l, i) => ({
            lineIndex: i,
            stemBranch: l.stemBranch || '',
            relationType: l.relation || '',
            isHost: i === (hexResult.hostLine ?? -1),
            isGuest: i === (hexResult.guestLine ?? -1)
          }));
        }
      } catch (e) {
        Logger.warn('[YaoProfileBuilder.fromWorld] 推导失败:', e.message);
      }
    }
    
    profile.contextHint = 'world';
    return profile;
  }

  /**
   * 从派系数据构建 yaoProfile（预留扩展）
   * @param {Object} faction
   * @param {Object} options - { hexName }
   * @returns {Object}
   */
  static fromFaction(faction, options = {}) {
    const profile = this.createEmpty('faction');
    // I2-OLDBUG-B：真实 Faction.hexagram 是 String（首领本命卦）；兼容旧 wrong-shape 对象。
    // 不改两个 null+options.hexName 的 caller，不实现 aggregationHint.weighted。
    const factionHexName = typeof faction?.hexagram === 'string'
      ? faction.hexagram
      : (faction?.hexagram?.name || '');
    const hexName = factionHexName || options.hexName || '';
    if (hexName) {
      try {
        const hexResult = nayiaEngine.deriveHexagram(hexName);
        if (hexResult && hexResult.lines) {
          profile.hexagram = hexName;
          profile.yaoArray = hexResult.lines.map(l => l.value ?? 0);
          profile.wuxing.baseElement = hexResult.element || '';
          profile.wuxing.palaceElement = hexResult.palaceElement || '';
        }
      } catch (e) {
        Logger.warn('[YaoProfileBuilder.fromFaction] 推导失败:', e.message);
      }
    }
    profile.contextHint = 'faction';
    return profile;
  }

  /**
   * 凝练层聚合：从多颗珠子聚合 yaoProfile
   *
   * 逻辑来源：consolidationEngine._aggregateYaoProfile（Task-2.1）
   *
   * @param {Array} beads - 源珠子数组
   * @param {String|Number} targetLayer - 'day'|'month'|'year'|2|3|4
   * @returns {Object|undefined}
   */
  static fromBeads(beads, targetLayer) {
    // 统一 targetLayer 为数字
    let layerNum = targetLayer;
    if (typeof targetLayer === 'string') {
      const layerMap = { 'day': 2, 'month': 3, 'year': 4 };
      layerNum = layerMap[targetLayer] || 2;
    }

    // 5层及以上预留，不聚合
    if (layerNum >= 5) return undefined;

    try {
      // 过滤含 yaoProfile 的源珠子
      const validBeads = beads.filter(b => b.yaoProfile && b.yaoProfile.hexagram);
      if (validBeads.length === 0) return undefined;

      // 1. 众数卦聚合（聚合键=每珠此刻滑动卦；众数=此刻卦众数/非本命卦）
      const hexagramCounts = {};
      for (const b of validBeads) {
        const h = b.yaoProfile.hexagram;
        if (h) hexagramCounts[h] = (hexagramCounts[h] || 0) + 1;
      }
      let dominantHexagram = '';
      let maxCount = 0;
      for (const [h, c] of Object.entries(hexagramCounts)) {
        if (c > maxCount) {
          maxCount = c;
          dominantHexagram = h;
        }
      }
      if (!dominantHexagram) return undefined;

      // 2. 调用 nayiaEngine 获取卦完整信息
      const nayiaResult = nayiaEngine.deriveHexagram(dominantHexagram);
      if (!nayiaResult || !nayiaResult.lines) return undefined;

      const yaoArray = nayiaResult.lines.map(l => l.value);

      // 3. 线位偏移频率统计
      const offsetCounts = [0, 0, 0, 0, 0, 0];
      for (const b of validBeads) {
        const offsets = b.yaoProfile.yaoOffsets || [];
        for (const o of offsets) {
          if (Number.isInteger(o) && o >= 0 && o <= 5) {
            offsetCounts[o]++;
          }
        }
      }
      const OFFSET_THRESHOLD = 3;
      const activeOffsets = [];
      for (let i = 0; i < 6; i++) {
        if (offsetCounts[i] >= OFFSET_THRESHOLD) activeOffsets.push(i);
      }

      // 4. wuxing 填充
      const firstBead = validBeads[0];
      const spacetime = firstBead.spacetime || {};
      const dateInput = {
        year: spacetime.year,
        month: spacetime.month,
        day: spacetime.day
      };
      // I2：fromBeads 补齐第一颗珠的时辰（0..11）。只在合法辰位时带 hour；
      // 无 hour / 非法 ⇒ 沿用 deriveWuxingStrength 的二源退化（月令+日辰），不静默假造 hour。
      if (Number.isInteger(spacetime.hour) && spacetime.hour >= 0 && spacetime.hour <= 11) {
        dateInput.hour = spacetime.hour;
      }

      const targetElement = nayiaResult.trigrams?.upper?.element;
      // I2b-OLDBUG-F4：无时令/推导失败不再假称合法「休」；用 neutral 占位并留 marker。
      let strengthLevel = 'neutral';
      let strengthFallback = !targetElement;
      if (targetElement) {
        try {
          const wuxingResult = celestialEngine.deriveWuxingStrength(dateInput, targetElement);
          if (wuxingResult?.strengthLevel) strengthLevel = wuxingResult.strengthLevel;
          else strengthFallback = true;
        } catch (e) {
          strengthFallback = true;
          Logger.warn('[YaoProfileBuilder.fromBeads] deriveWuxingStrength 失败:', e.message);
        }
      }

      // TODO-0520-BASELINE: monthBaseline/dayBaseline 当前为简化实现
      const BASELINE_MAP = { '旺': 1.0, '相': 0.7, '休': 0.4, '囚': 0.2, '死': 0.1 };
      const baseline = BASELINE_MAP[strengthLevel] || 0.5;

      const wuxingLines = nayiaResult.lines.map((l, i) => ({
        lineIndex: i,
        element: l.element || '',
        strengthLevel,
        monthBaseline: baseline,
        dayBaseline: baseline
      }));

      // 5. 天象元素修正（v1.0 新增）
      const celestialElements = beads
        .filter(b => b.celestial?.composite?.element)
        .map(b => b.celestial.composite.element);

      if (celestialElements.length > 0) {
        const elementCounts = celestialElements.reduce((acc, el) => {
          acc[el] = (acc[el] || 0) + 1;
          return acc;
        }, {});
        const topElement = Object.entries(elementCounts)
          .sort((a, b) => b[1] - a[1])[0]?.[0];

        if (topElement) {
          const LEVEL_ORDER = ['死', '囚', '休', '相', '旺'];
          wuxingLines.forEach(line => {
            if (!line.element) return;
            try {
              const result = celestialEngine.getElementRelationV2(line.element, topElement);
              const relation = result.relation;
              let shouldModify = false;
              let direction = 0;
              if (relation === '被生') {
                direction = +1; shouldModify = true;
              } else if (relation === '被克') {
                direction = -1; shouldModify = true;
              }
              if (shouldModify) {
                const currentIdx = LEVEL_ORDER.indexOf(line.strengthLevel);
                if (currentIdx >= 0) {
                  const newIdx = Math.max(0, Math.min(LEVEL_ORDER.length - 1, currentIdx + direction));
                  const newLevel = LEVEL_ORDER[newIdx];
                  if (newLevel !== line.strengthLevel) {
                    line.strengthLevel = newLevel;
                    line.celestialOverride = true;
                    line.celestialModifier = `${topElement}${relation === '被生' ? '生' : '克'}${line.element}`;
                  }
                }
              }
            } catch (e) {
              // 忽略单个线位修正失败
            }
          });
        }
      }

      // 6. nayia 填充
      const nayiaLines = nayiaResult.lines.map((l, i) => ({
        lineIndex: i,
        stemBranch: l.stemBranch || '',
        relationType: l.relation || '',
        isHost: !!l.isHost,
        isGuest: !!l.isGuest
      }));

      // 7. trajectory
      const triggerMap = { 2: 'day_consolidation', 3: 'month_consolidation', 4: 'year_consolidation' };
      const trigger = triggerMap[layerNum] || 'consolidation';
      const trajectory = [{
        date: new Date(),
        trigger,
        preHexagram: dominantHexagram,
        postHexagram: activeOffsets.length > 0
          ? (nayiaEngine.getChangedHexagram(dominantHexagram, activeOffsets[0]) || dominantHexagram)
          : dominantHexagram,
        offsetIndex: activeOffsets.length > 0 ? activeOffsets[0] : -1
      }];

      // ═══ P2: ⑨ dominantYao 统计 ═══
      const positionCounts = [0, 0, 0, 0, 0, 0];
      for (const b of validBeads) {
        const offsets = b.yaoProfile?.yaoOffsets || [];
        for (const o of offsets) {
          if (Number.isInteger(o) && o >= 0 && o <= 5) positionCounts[o]++;
        }
      }
      let dominantPosition = -1, maxPos = 0;
      for (let i = 0; i < 6; i++) {
        if (positionCounts[i] > maxPos) { maxPos = positionCounts[i]; dominantPosition = i; }
      }
      if (dominantPosition >= 0 && !activeOffsets.includes(dominantPosition)) {
        activeOffsets.unshift(dominantPosition);
      }

      // ═══ P2: ⑩ preManifest / postManifest ═══
      const lastBead = validBeads[validBeads.length - 1];
      const preManifest = firstBead
        ? `${firstBead.yaoProfile?.hexagram || ''}:${(firstBead.yaoProfile?.yaoOffsets || []).join(',')}`
        : '';
      const postManifest = lastBead
        ? `${lastBead.yaoProfile?.hexagram || ''}:${(lastBead.yaoProfile?.yaoOffsets || []).join(',')}`
        : '';

      // ═══ P2: ⑪ shiftDirection + narrativeArc ═══
      const firstHex = firstBead?.yaoProfile?.hexagram;
      const lastHex = lastBead?.yaoProfile?.hexagram;
      let shiftDirection = '未变';
      if (firstHex && lastHex) {
        if (firstHex !== lastHex) shiftDirection = '趋于完整';
        else if (activeOffsets.length > 0) shiftDirection = '振荡';
      }
      const narrativeArc = firstHex && lastHex
        ? `${firstHex}→${lastHex}，${shiftDirection}`
        : (dominantHexagram || '');

      // ═══ P2-5: ⑫ fieldHexagram 四层合成 ═══
      let fieldHexagram = undefined;
      try {
        // temporal — 从珠子 celestial 快照取主导卦
        const celestialHexagrams = beads
          .filter(b => b.celestial?.composite?.hexagram)
          .map(b => b.celestial.composite.hexagram);
        const freq = {};
        celestialHexagrams.forEach(h => { freq[h] = (freq[h] || 0) + 1; });
        const temporalHex = Object.entries(freq).sort((a, b) => b[1] - a[1])[0]?.[0] || dominantHexagram;

        // spatial — 从场景珠子或 spacetime 推断
        const spatialHex = firstBead?.spacetime?.sceneId
          ? (beads.find(b => b.ownerType === 'scene')?.yaoProfile?.hexagram || dominantHexagram)
          : dominantHexagram;

        // composite — 上卦天时 ⊕ 下卦地利
        const compositeName = temporalHex && spatialHex
          ? `${temporalHex}·${spatialHex}` : dominantHexagram;

        fieldHexagram = {
          temporal:  { name: temporalHex, symbol: '' },
          spatial:   { name: spatialHex, symbol: '' },
          celestial: { name: temporalHex, symbol: '' },
          composite: { name: compositeName, symbol: '', generationMethod: 'rule_based' }
        };
      } catch (e) {
        Logger.warn('[YaoProfileBuilder.fromBeads] 四层合成失败:', e.message);
      }

      return {
        // hexagram=此刻卦众数/非本命卦（仅聚合参考）；本命卦在 charDoc.congenital.hexagram，勿混；fieldHexagram.composite 为场域卦
        hexagram: dominantHexagram,
        yaoArray,
        yaoOffsets: activeOffsets,
        trajectory,
        wuxing: {
          baseElement: targetElement || '',
          palaceElement: nayiaResult.palaceElement || '',
          ...(strengthFallback ? { strengthFallback: true } : {}),
          lines: wuxingLines
        },
        nayia: {
          mapId: dominantHexagram,
          lines: nayiaLines
        },
        contextHint: 'generic',
        prophecyHint: '',
        karmicWeight: 0,
        // P2 新增
        narrativeArc,
        shiftDirection,
        preManifest,
        postManifest,
        fieldHexagram
      };
    } catch (err) {
      Logger.warn('[YaoProfileBuilder.fromBeads] 聚合失败:', err.message);
      return undefined;
    }
  }
}

module.exports = YaoProfileBuilder;
