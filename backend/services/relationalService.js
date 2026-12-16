const Logger = require('../utils/logger');

const RESONANCE_MAP = {
  '坎为水+震为雷': { type: '雷水解', mood: '破冰承托', baseConstraints: { pause: '轻半分', touch: '允许' } },
  '坎为水+离为火': { type: '水火未济', mood: '试探灼伤', baseConstraints: { pause: '多一息', touch: '回避' } },
  '坎为水+坤为地': { type: '地水师', mood: '地被浸润', baseConstraints: { pause: '正常', touch: '承托' } },
  '坎为水+乾为天': { type: '水天需', mood: '水在天上', baseConstraints: { pause: '重半分', touch: '仰望' } },
  '坎为水+巽为风': { type: '水风井', mood: '入于微隙', baseConstraints: { pause: '延迟', touch: '渗透' } },
  '坎为水+艮为山': { type: '水山蹇', mood: '遇山而止', baseConstraints: { pause: '极重', touch: '边界' } },
  '坎为水+兑为泽': { type: '水泽节', mood: '缺口共鸣', baseConstraints: { pause: '轻', touch: '试探' } },

  '离为火+震为雷': { type: '火雷噬嗑', mood: '雷电交加', baseConstraints: { pause: '短', touch: '灼热' } },
  '离为火+坤为地': { type: '地火明夷', mood: '火入地中', baseConstraints: { pause: '重', touch: '暗涌' } },
  '离为火+乾为天': { type: '天火同人', mood: '天火同光', baseConstraints: { pause: '正常', touch: '共鸣' } },
  '离为火+巽为风': { type: '风火家人', mood: '风助火势', baseConstraints: { pause: '轻', touch: '亲近' } },
  '离为火+艮为山': { type: '山火贲', mood: '火映山形', baseConstraints: { pause: '正常', touch: '观望' } },
  '离为火+兑为泽': { type: '泽火革', mood: '泽灭火焰', baseConstraints: { pause: '重', touch: '变革' } },

  '乾为天+坤为地': { type: '天地否', mood: '天地不交', baseConstraints: { pause: '极重', touch: '隔绝' } },
  '乾为天+震为雷': { type: '天雷无妄', mood: '天雷震动', baseConstraints: { pause: '短', touch: '震撼' } },
  '乾为天+巽为风': { type: '天风姤', mood: '天风相遇', baseConstraints: { pause: '轻', touch: '试探' } },
  '乾为天+艮为山': { type: '天山遁', mood: '天远于山', baseConstraints: { pause: '重', touch: '退避' } },
  '乾为天+兑为泽': { type: '天泽履', mood: '天行泽上', baseConstraints: { pause: '正常', touch: '谨慎' } },

  '坤为地+震为雷': { type: '地雷复', mood: '雷入地中', baseConstraints: { pause: '重', touch: '孕育' } },
  '坤为地+巽为风': { type: '地风升', mood: '风升于地', baseConstraints: { pause: '轻', touch: '上升' } },
  '坤为地+艮为山': { type: '地山谦', mood: '山藏于地', baseConstraints: { pause: '正常', touch: '谦和' } },
  '坤为地+兑为泽': { type: '地泽临', mood: '泽临于地', baseConstraints: { pause: '轻', touch: '亲近' } },

  '震为雷+巽为风': { type: '雷风恒', mood: '雷风相薄', baseConstraints: { pause: '正常', touch: '持久' } },
  '震为雷+艮为山': { type: '雷山小过', mood: '雷遇山止', baseConstraints: { pause: '重', touch: '边界' } },
  '震为雷+兑为泽': { type: '雷泽归妹', mood: '雷动泽应', baseConstraints: { pause: '轻', touch: '呼应' } },

  '巽为风+艮为山': { type: '风山渐', mood: '风入于山', baseConstraints: { pause: '正常', touch: '渐进' } },
  '巽为风+兑为泽': { type: '风泽中孚', mood: '风行泽上', baseConstraints: { pause: '轻', touch: '信任' } },

  '艮为山+兑为泽': { type: '山泽损', mood: '山压泽上', baseConstraints: { pause: '重', touch: '损耗' } },

  '坎为水+坎为水': { type: '坎为水', mood: '共振沉默', baseConstraints: { pause: '同频', touch: '共陷' } },
  '离为火+离为火': { type: '离为火', mood: '共振燃烧', baseConstraints: { pause: '同频', touch: '共燃' } },
  '乾为天+乾为天': { type: '乾为天', mood: '共振刚健', baseConstraints: { pause: '同频', touch: '共进' } },
  '坤为地+坤为地': { type: '坤为地', mood: '共振承载', baseConstraints: { pause: '同频', touch: '共承' } },
  '震为雷+震为雷': { type: '震为雷', mood: '共振震动', baseConstraints: { pause: '同频', touch: '共震' } },
  '巽为风+巽为风': { type: '巽为风', mood: '共振渗透', baseConstraints: { pause: '同频', touch: '共入' } },
  '艮为山+艮为山': { type: '艮为山', mood: '共振静止', baseConstraints: { pause: '同频', touch: '共止' } },
  '兑为泽+兑为泽': { type: '兑为泽', mood: '共振缺口', baseConstraints: { pause: '同频', touch: '共悦' } }
};

const DEFAULT_RESONANCE = {
  type: '相违',
  mood: '未知张力',
  baseConstraints: { pause: '正常', touch: '观望' }
};

class RelationalService {

  static calculateResonance(hexagramA, hexagramB) {
    if (!hexagramA || !hexagramB) {
      return { ...DEFAULT_RESONANCE, type: '无卦' };
    }

    const congenital = this.getCongenitalResonance(hexagramA, hexagramB);

    Logger.info('[RelationalService] 缘相计算:', hexagramA, '+', hexagramB, '=', congenital.type);

    return {
      type: congenital.type,
      mood: congenital.mood,
      baseConstraints: congenital.baseConstraints
    };
  }

  static getCongenitalResonance(hexagramA, hexagramB) {
    const key = `${hexagramA}+${hexagramB}`;
    const reverseKey = `${hexagramB}+${hexagramA}`;

    return RESONANCE_MAP[key] || RESONANCE_MAP[reverseKey] || DEFAULT_RESONANCE;
  }

  static generatePrompt(params) {
    const { character, player, resonance, detailLevel } = params;

    if (!resonance || resonance.type === '无卦') return '';

    const lines = [];
    lines.push('【缘相·先天相合】');

    const playerName = player?.name || '玩家';
    const charName = character?.name || '角色';

    lines.push(`${charName}与${playerName}的卦象叠加为${resonance.type}（${resonance.mood}）。`);

    if (resonance.baseConstraints) {
      const bc = resonance.baseConstraints;
      const constraints = [];
      if (bc.pause) constraints.push(`句号${bc.pause}`);
      if (bc.touch) constraints.push(`触碰${bc.touch}`);
      if (constraints.length > 0) {
        lines.push(`基础语气约束：${constraints.join('，')}。`);
      }
    }

    // TD-YAOCHAIN-P3（2026-08-21）：双端 yaoOffsets 均死（玩家侧 acquired 恒空、角色侧已迁 houtian），
    // 条件降级为角色侧单端有 houtian.yaoDrift 即触发（玩家侧 houtian 属独立子系统，圈外）
    if (character?.houtian?.yaoDrift) {
      lines.push(this.generateAcquiredResponse(character));
    }

    return lines.join('\n');
  }

  static generateAcquiredResponse(character) {
    const yaoDrift = character?.houtian?.yaoDrift;
    if (!yaoDrift) return '';
    const yaoNames = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'];
    const responses = [];
    for (let i = 0; i < 6; i++) {
      const v = yaoDrift[String(i)];
      if (typeof v !== 'number') continue;
      if (v > 0.5) responses.push(`${yaoNames[i]}偏阳`);
      else if (v < 0.5) responses.push(`${yaoNames[i]}偏阴`);
    }
    if (!responses.length) return '';
    // 段长预算：单端 3 条微偏移短语以内
    return `后天爻态偏移：${responses.slice(0, 3).join('、')}。`;
  }

  static getResonanceTypeName(type) {
    const typeNames = {
      '雷水解': '破冰·承托',
      '水火未济': '试探·灼伤',
      '地水师': '浸润·承载',
      '水天需': '仰望·等待',
      '水风井': '渗透·微隙',
      '水山蹇': '遇止·边界',
      '水泽节': '缺口·共鸣',
      '火雷噬嗑': '雷电·交加',
      '地火明夷': '暗涌·压抑',
      '天火同人': '同光·共鸣',
      '风火家人': '亲近·风助',
      '山火贲': '映照·观望',
      '泽火革': '变革·淬炼',
      '天地否': '隔绝·不交',
      '天雷无妄': '震撼·真实',
      '天风姤': '相遇·试探',
      '天山遁': '退避·远离',
      '天泽履': '谨慎·践行',
      '地雷复': '孕育·复归',
      '地风升': '上升·渐进',
      '地山谦': '谦和·包容',
      '地泽临': '亲近·临在',
      '雷风恒': '持久·相薄',
      '雷山小过': '边界·微过',
      '雷泽归妹': '呼应·归依',
      '风山渐': '渐进·渗透',
      '风泽中孚': '信任·风行',
      '山泽损': '损耗·压制',
      '相违': '未知·张力'
    };

    return typeNames[type] || type;
  }
}

module.exports = RelationalService;