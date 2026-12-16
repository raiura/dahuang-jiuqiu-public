/**
 * xiangshuJudgmentService.js — 象数判定服务（观外行为判定·零 AI 纯查表）
 *
 * SPRINT-GUANWAI-P1（TD-GUANWAI-P1-20260817，雷 2026-08-17 定音 XS-1~4）：
 *   XS-1：B+C 路径——独立服务（判定确定性）+ 素材透传（叙事化留给观内 AI）
 *   XS-2：六亲→行为倾向 传统语义初版（妻财=经营掌控/官鬼=制约戒备/兄弟=切磋平辈/
 *         子孙=助益生养/父母=庇护教导），实测标定后调整
 *   XS-3：时辰旺衰参与（旺相主动/休囚被动）
 *   XS-4：本批只算 NPC↔场景 单层（39 号会典 §5.2 气运压缩已完成）；NPC×NPC 双方留 P2
 *
 * 数据源（全部现成，纯查表无副作用）：
 *   - nayiaEngine.getRelationBetweenHexagrams（卦宫五行推导六亲缘相）
 *   - WUXING_RELATION_MAP（trigram-core.js，主体五行×客体五行→六亲）
 *   - celestialEngine.deriveHourHexagram（时辰→五行，调用方传入 hourElement）
 *
 * 铁律：本服务纯函数、零 AI、零 DB——判定免费，凝练才花钱（D6/D7 定音）。
 * fail-open：卦象数据缺失（前置核查实证 65 场景仅部分持有 hexagram）时返回 null，
 * 调用方降级为无判定素材，不阻断珠子产出。
 */

const nayiaEngine = require('./nayiaEngine');
const { WUXING_RELATION_MAP } = require('../constants/trigram-core');

// XS-2 定音：六亲 → 行为倾向（传统语义初版，实测标定调整）
const LIUQIN_TENDENCY = {
  '妻财': '经营掌控',
  '官鬼': '制约戒备',
  '兄弟': '切磋平辈',
  '子孙': '助益生养',
  '父母': '庇护教导'
};

// XS-3 定音：时辰五行对 NPC 卦宫五行的影响 → 旺衰姿态
// 查表方向：WUXING_RELATION_MAP[时辰][NPC]（时辰为主体），结果从 NPC 视角解读：
//   子孙=时辰生 NPC（得生助·旺相）；兄弟=同气比和（旺）；
//   官鬼=NPC 克时辰（官鬼=克我者，时辰为"我"时被 NPC 克——NPC 耗力而为）；
//   父母=NPC 生时辰（父母=生我者——NPC 泄气·休）；妻财=时辰克 NPC（受制·休囚）
const HOUR_STANCE = {
  '子孙': '主动',
  '兄弟': '主动',
  '官鬼': '平和',
  '父母': '平和',
  '妻财': '被动'
};

class XiangshuJudgmentService {
  /**
   * 判定 NPC↔场景 互动倾向（观外行为判定·零 AI 纯查表）
   *
   * @param {Object} params
   * @param {Object|String} [params.npcHexagram] - NPC 后天卦（character.congenital.hexagram 或卦名字符串）
   * @param {Object|String} [params.sceneHexagram] - 场景卦象（scene.hexagram，终止层持有，或卦名字符串）
   * @param {String} [params.hourElement] - 时辰五行（celestialEngine.deriveHourHexagram(hourIndex).element）
   * @returns {Object|null} 数据不足时返回 null（fail-open）：
   *   {
   *     relation:    六亲（妻财/官鬼/兄弟/子孙/父母）——NPC 视场景
   *     tendency:    行为倾向（XS-2 传统语义）
   *     templateKey: summary 模板选择键（=relation；未知时 'default'）
   *     modifiers:   { hourElement, hourRelation, stance } | null（XS-3 旺衰修正）
   *     elements:    { npc, scene } 卦宫五行（素材透传用）
   *   }
   */
  static judgeInteraction({ npcHexagram, sceneHexagram, hourElement } = {}) {
    const npcName = typeof npcHexagram === 'string' ? npcHexagram : npcHexagram?.name;
    const sceneName = typeof sceneHexagram === 'string' ? sceneHexagram : sceneHexagram?.name;
    if (!npcName || !sceneName) return null;

    // 卦宫五行推导六亲（nayiaEngine 纯函数——前置核查已确认无副作用）
    const rel = nayiaEngine.getRelationBetweenHexagrams(npcName, sceneName);
    if (!rel || !rel.playerAsSelf || rel.playerAsSelf === '未知') return null;

    const relation = rel.playerAsSelf;
    const tendency = LIUQIN_TENDENCY[relation] || null;

    // XS-3：时辰旺衰修正（hourElement 缺失/非法时不参与，不阻断）
    let modifiers = null;
    if (hourElement && WUXING_RELATION_MAP[hourElement]) {
      const hourRelation = WUXING_RELATION_MAP[hourElement][rel.elementA] || null;
      if (hourRelation) {
        modifiers = {
          hourElement,
          hourRelation,
          stance: HOUR_STANCE[hourRelation] || '平和'
        };
      }
    }

    return {
      relation,
      tendency,
      templateKey: tendency ? relation : 'default',
      modifiers,
      elements: { npc: rel.elementA, scene: rel.elementB }
    };
  }

  /**
   * 判定 NPC×NPC 双方互动倾向（SPRINT-GUANWAI-P2，XS-4 定音扩展：P1 单层 → P2 双方）
   *
   * @param {Object} params
   * @param {Object|String} [params.npcHexagram] - 发起方 NPC 后天卦（A）
   * @param {Object|String} [params.otherHexagram] - 对方 NPC 后天卦（B）
   * @param {Object|String} [params.sceneHexagram] - 场景卦象（素材透传：A 视场景六亲，不参与触发门槛）
   * @param {String} [params.hourElement] - 时辰五行（XS-3 旺衰修正，对发起方 A）
   * @returns {Object|null} 数据不足时返回 null（fail-open）：
   *   {
   *     relation:        A 视 B 六亲
   *     relationReverse: B 视 A 六亲（不可判定则 null）
   *     sceneRelation:   A 视场景六亲（sceneHexagram 缺失则 null）
   *     tendency / tendencyReverse: 六亲行为倾向（XS-2）
   *     templateKey:     summary 模板选择键（=relation；未知时 'default'）
   *     modifiers:       { hourElement, hourRelation, stance } | null（旺衰修正，对 A）
   *     elements:        { npc, other, scene? } 卦宫五行
   *   }
   */
  static judgeMutualInteraction({ npcHexagram, otherHexagram, sceneHexagram, hourElement } = {}) {
    const aName = typeof npcHexagram === 'string' ? npcHexagram : npcHexagram?.name;
    const bName = typeof otherHexagram === 'string' ? otherHexagram : otherHexagram?.name;
    if (!aName || !bName) return null;

    const relAB = nayiaEngine.getRelationBetweenHexagrams(aName, bName);
    if (!relAB || !relAB.playerAsSelf || relAB.playerAsSelf === '未知') return null;

    const relBA = nayiaEngine.getRelationBetweenHexagrams(bName, aName);
    const relationAB = relAB.playerAsSelf;
    const relationBA = (relBA?.playerAsSelf && relBA.playerAsSelf !== '未知') ? relBA.playerAsSelf : null;

    // 场景缘相（素材透传，XS-1 B+C：判定素材留观内叙事化）
    const sName = typeof sceneHexagram === 'string' ? sceneHexagram : sceneHexagram?.name;
    let sceneRelation = null;
    let sceneElement = undefined;
    if (sName) {
      const relAS = nayiaEngine.getRelationBetweenHexagrams(aName, sName);
      if (relAS?.playerAsSelf && relAS.playerAsSelf !== '未知') {
        sceneRelation = relAS.playerAsSelf;
        sceneElement = relAS.elementB;
      }
    }

    // XS-3：时辰旺衰修正（对发起方 A；hourElement 缺失/非法时不参与，不阻断）
    let modifiers = null;
    if (hourElement && WUXING_RELATION_MAP[hourElement]) {
      const hourRelation = WUXING_RELATION_MAP[hourElement][relAB.elementA] || null;
      if (hourRelation) {
        modifiers = {
          hourElement,
          hourRelation,
          stance: HOUR_STANCE[hourRelation] || '平和'
        };
      }
    }

    return {
      relation: relationAB,
      relationReverse: relationBA,
      sceneRelation,
      tendency: LIUQIN_TENDENCY[relationAB] || null,
      tendencyReverse: relationBA ? (LIUQIN_TENDENCY[relationBA] || null) : null,
      templateKey: LIUQIN_TENDENCY[relationAB] ? relationAB : 'default',
      modifiers,
      elements: sceneElement !== undefined
        ? { npc: relAB.elementA, other: relAB.elementB, scene: sceneElement }
        : { npc: relAB.elementA, other: relAB.elementB }
    };
  }
}

module.exports = XiangshuJudgmentService;
module.exports.LIUQIN_TENDENCY = LIUQIN_TENDENCY;
module.exports.HOUR_STANCE = HOUR_STANCE;
