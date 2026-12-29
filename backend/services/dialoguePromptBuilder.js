const Logger = require('../utils/logger');
const PromptAssembler = require('./promptAssembler');
const normalizeCharacterData = require('../utils/normalizeCharacterData');
const { genderShort, buildPronounMappingLine } = require('../utils/genderPromptSupport');
const { withDerivedObservationProtocol } = require('../utils/observationProtocolFallback'); // D5：prompt 侧观法兜底
const nayiaEngine = require('./nayiaEngine');
// E3-PROMPT Step4b（2026-08-25）：变爻位新卦爻辞——当前卦六爻爻辞权威源（YAO_TEXTS：'卦名|初' 键，390/390 全填）
const { YAO_TEXTS } = require('../constants/trigram-core');
// ★S2①：记忆长廊行格式**唯一来源**（三渲染面共用）——★TD-20260916-QIANLONG-TIMEFIX S2③ 的
//   「层号 → 中文标签走唯一派生表（修「世/运/会/元一律标年」）」**由它承担**：
//   承重行 = `memoryGalleryFormatter.js:60` / `:73`（该文件 `:27` require `LAYER_LABEL_BY_NUM`）。
//   ★D-8 义①（2026-09-30 已批）：本文件此前的同名 require 是**假接线**（文件内对该符号零引用），已删——
//   注释不再宣称本文件直连派生表（判例 ③-7 声明不得超发 · ⑤-19 承重行须指名）。
const { formatMemoryGalleryLines } = require('./memoryGalleryFormatter');
// ★★TD-20261106-ACTDOM-P6 追令（2026-11-06 20:0x）：行动认知判定 **唯一处**（导演层与 standard 面共用）
//   —— standard 面此前完全没有"她知不知道"的观测面；本批用同一个纯函数判、用同一个格式打针。
const { actionCognitionOf } = require('./memoryGalleryFormatter');
// ★TD-20260926-COGGATE（N-1 认知闸）：认知注记文案**单源**（acquaintanceService·判例㉑禁手抄）——
//   三渲染面（standard scene/single·导演链）同文；全角括号·禁【】·行尾追加。
const { cognitionNote, COGNITION_DISCIPLINE_LINE, playerRenownNote, _identityDisciplineLine } = require('./acquaintanceService');
// ★TD-20261003-NAMEECONOMY（§八.4）：纪律行改**条件函数** `_identityDisciplineLine()` 取用（缺省单句逐字不变）；
//   字面量单源仍锚 acquaintanceService.COGNITION_DISCIPLINE_LINE（import 留作 C11 源码钉锚点·本文件不再直用）。

// DC-01 M1: 系统占位符消息，不应写入对话历史或原始对话 section
const SYSTEM_PLACEHOLDERS = [
  'continue', '继续',
  'next', '下一步', 'go on',
  '...', '…'
];

function isSystemPlaceholder(message) {
  if (!message) return true;
  const trimmed = message.trim();
  if (!trimmed) return true;
  return SYSTEM_PLACEHOLDERS.includes(trimmed.toLowerCase());
}

// SETTINGS-P2-2026-0722 方案A：用户世界口吻/输出补充读取，fail-open 回退硬编码现状
const DEFAULT_DIALOGUE_SYSTEM_PROMPT = '你是一个修仙世界的故事讲述者，需要根据用户提供的信息生成故事内容。';

function resolveDialogueSystemPrompt(aiSettings) {
  try {
    const v = aiSettings?.modules?.dialogue?.systemPrompt;
    return (typeof v === 'string' && v.trim()) ? v.trim() : DEFAULT_DIALOGUE_SYSTEM_PROMPT;
  } catch { return DEFAULT_DIALOGUE_SYSTEM_PROMPT; }
}

function resolveDialogueOutputAppendix(aiSettings) {
  try {
    const v = aiSettings?.modules?.dialogue?.outputAppendix;
    return (typeof v === 'string' && v.trim()) ? v.trim() : '';
  } catch { return ''; }
}

/**
 * 相对时间标注（游戏内时间距离 → 中文标签）
 * ★TD-20260916-QIANLONG-TIMEFIX S2①：本文件原先自带的实现已**删除** —— 行格式与口径收回
 *   `memoryGalleryFormatter`（三渲染面共用·判例㉑）。此处保留 `relTimeLabel` 名字作**转发**，
 *   供本文件其它旧调用点平滑过渡（口径与 `memoryGalleryFormatter.relTimeLabel` **逐字同式**）。
 */
const { relTimeLabel } = require('./memoryGalleryFormatter');

/**
 * 构建角色 prompt 卡片。
 * 优先使用 V3 core 字段动态拼接，避免直接读取陈旧的 character.prompt（可能含数值化关系描述）。
 * 如果是 Mongoose 实例且已提供 buildPrompt()/generatePrompt()，则调用其清理后的生成方法。
 *
 * V3 角色卡需完整注入：core 人设、本命卦、八字命盘、六爻、象物锚点、观法参数。
 */
function getDetailLevel(character) {
  if (!character) return 'full';
  const data = normalizeCharacterData(character) || {};
  const type = data.acquired?.detailLevel?.type;
  return ['full', 'medium', 'minimal'].includes(type) ? type : 'full';
}

/**
 * Phase 3: 统一角色有效卦象读取优先级。
 * 01 号 §3.25 优先级：acquiredHexagram > acquired.currentHexagram > congenital.hexagram.name
 */
function getEffectiveHexagram(character) {
  const data = normalizeCharacterData(character) || {};
  return data.acquiredHexagram
    || data.acquired?.currentHexagram
    || data.congenital?.hexagram?.name
    || null;
}

function buildCharacterPromptCard(character, detailLevelOverride) {
  if (!character) return '（无详细设定）';

  // Phase 3: 统一消费端输入规范化
  // ★D5：空观法卡在 prompt 入口统一兜底（纯读；已有 op 原样返回）
  let data = normalizeCharacterData(character);
  data = withDerivedObservationProtocol(data);
  if (!data) return '（无详细设定）';

  // E3-PROMPT Step4b（P1-④ 感知层 medium 机制）：detailLevelOverride 覆盖角色数据级默认——
  // 感知/独白链（identityCardBuilder.buildIdentityCard）以 medium 注入「八为底九为色」全卦合成视图
  const detailLevel = detailLevelOverride || getDetailLevel(data);

  // Phase 3 DEBUG: 记录构建路径
  const debug = process.env.DEBUG_SCENE_CARD;
  if (debug) {
    Logger.info('[DEBUG-BCPC] buildCharacterPromptCard start', {
      name: data.name,
      isMongoose: typeof character.toObject === 'function',
      hasCongenital: !!data.congenital,
      hasHexagramName: !!data.congenital?.hexagram?.name,
      sixYaoLength: data.congenital?.sixYao?.length,
      detailLevel
    });
  }

  // 基于 V3 core 字段拼接（唯一路径）
  // BUG-2026-0720-V1-LEGACY-POLLUTION: 移除 V1 注入（description/personality/scenario/firstMessage/goal/abilities/items）
  // V3 角色用 congenital/hexagramText/sixYao/observationProtocol 等象数字段定义，不再注入 V1 简单描述
  // 回归监控：如发现 prompt 中缺少角色基础描述，检查 congenital.hexagramText 和 observationProtocol 是否完整
  const core = data.core || {};
  const parts = [`【角色】${data.name}`];
  // 2026-12-25 代词治理 P0：NPC 卡显式中文性别（identityCard 同源 ⇒ 标准/导演/感知/独白四面同享）
  const _charGender = genderShort(data.gender);
  if (_charGender) parts.push(`\n【性别】${_charGender}`);
  if (core.worldConnection?.faction || core.worldConnection?.location) {
    const faction = core.worldConnection?.faction || '无';
    const location = core.worldConnection?.location || '未知';
    parts.push(`\n【所属】${faction} | ${location}`);
  }
  // TD-FACTIONREL-RANK（势力谱系·称号体系·身份层）：单独【身份】段——谱系称号 + 同级地位差描述
  // 数据源：data.factionTitle（谱系称号·用名非ID）+ core.worldConnection.faction（势力）+ core.scenario/背景（同级地位差·个体情境）
  // 埋点（消费·谱系-叙事）见 CharacterAgent 侧·此处纯拼段
  if (data.factionTitle || core.worldConnection?.faction) {
    const faction = core.worldConnection?.faction || '';
    const title = data.factionTitle || '';
    // 同级地位差（个体情境·动态·从角色描述/背景聚合——外门弟子但师从上升峰主≠内门）
    const statusNote = (data.core?.scenario || data.scenario || '').toString().slice(0, 80);
    const idParts = [];
    if (faction) idParts.push(faction);
    if (title) idParts.push(title);
    const statusClause = statusNote ? `${statusNote}` : '';
    parts.push(`\n【身份】${idParts.join(' · ')}${statusClause ? ' ' + statusClause : ''}`);
    // 埋点（消费·谱系-叙事·用名非ID·静默）
    try {
      const { probe } = require('../utils/probeLogger');
      probe('谱系-叙事', `角色=${data.name} 身份=${idParts.join('·')} 有称号=${title ? 1 : 0} 有地位差=${statusNote ? 1 : 0}`);
    } catch (_) { /* 埋点静默 */ }
  }
  if (data.examples?.style || core.examples?.style) {
    parts.push(`\n【说话风格】${data.examples?.style || core.examples?.style}`);
  }

  // 本命卦 + 卦辞相译（统一使用有效卦象：优先后天，回退先天）
  const effectiveHexName = getEffectiveHexagram(data);
  const congenital = data.congenital || {};
  if (effectiveHexName) {
    let hexSymbol = congenital.hexagram?.symbol || '';
    if (effectiveHexName !== congenital.hexagram?.name) {
      try {
        const derived = nayiaEngine.deriveHexagram(effectiveHexName);
        hexSymbol = derived?.symbol || hexSymbol;
      } catch (err) {
        Logger.warn('[buildCharacterPromptCard] 推导有效卦 symbol 失败，沿用先天 symbol:', err.message);
      }
    }
    parts.push(`\n【本命卦】${hexSymbol} ${effectiveHexName}`);
    if (congenital.hexagramText?.translation && effectiveHexName === congenital.hexagram?.name) {
      parts.push(`卦辞：${congenital.hexagramText.translation}`);
    }
    if (congenital.hexagramText?.qiAnchor || congenital.hexagramText?.xinAnchor || congenital.hexagramText?.xingAnchor) {
      parts.push('\n【卦辞锚点】');
      if (congenital.hexagramText.qiAnchor) parts.push(`  气锚：${congenital.hexagramText.qiAnchor}`);
      if (congenital.hexagramText.xinAnchor) parts.push(`  心锚：${congenital.hexagramText.xinAnchor}`);
      if (congenital.hexagramText.xingAnchor) parts.push(`  形锚：${congenital.hexagramText.xingAnchor}`);
    }
  }

  // 八字命盘
  if (data.mingPan?.bazi) {
    const { year, month, day, hour } = data.mingPan.bazi;
    parts.push(`\n【先天八字】${year.gan}${year.zhi} ${month.gan}${month.zhi} ${day.gan}${day.zhi} ${hour.gan}${hour.zhi}`);
    if (data.mingPan.mingGong?.position) {
      parts.push(`命宫：${data.mingPan.mingGong.position} (${data.mingPan.mingGong.hexagram})`);
    }
    if (data.mingPan.qiYun?.direction) {
      parts.push(`起运：${data.mingPan.qiYun.direction}`);
    }
  } else {
    // 66-01 治理（批次 G）：mingPan.bazi 为 Registry WARN 级字段
    Logger.warn('[buildCharacterPromptCard] 角色缺少八字命盘数据（Registry: mingPan.bazi WARN）', {
      characterId: data._id?.toString?.() || data.characterId || 'unknown',
      characterName: data.name
    });
  }

  // 六爻、象物锚点
  const hexagramPrompt = buildHexagramPromptCard(data, detailLevel);
  if (hexagramPrompt) parts.push('\n' + hexagramPrompt);

  // 观法参数（minimal 粒度下省略）
  if (detailLevel !== 'minimal') {
    const observationPrompt = buildObservationPromptCard(data);
    if (observationPrompt) parts.push('\n' + observationPrompt);
  }

  // ★1C（2026-11-12）：体质不再单独成行——并入象物段·近取诸身（见 buildHexagramPromptCard）。

  const joined = parts.join('');
  // 2026-12-25 P0：长度基线把 `【角色】名` 与可选 `【性别】` 行一并扣除——
  // 防止「其余字段全空、仅有性别」把卡片顶过阈值而跳过下方 data.prompt/description 兜底。
  const _headerBaselineLen = `【角色】${data.name}`.length + (_charGender ? `\n【性别】${_charGender}`.length : 0);
  if (joined.length > _headerBaselineLen + 5) {
    return joined;
  }

  // 兜底：旧 prompt / description
  return data.prompt || data.description || '（无详细设定）';
}

/**
 * Phase 3: 为规范化后的角色数据构建先天卦象 prompt（含六爻、象物锚点）。
 * 不再区分 Mongoose 实例 / plain object，统一基于有效卦象（优先后天，回退先天）拼接。
 */
function buildHexagramPromptCard(character, detailLevel = 'full') {
  const data = normalizeCharacterData(character);
  const effectiveName = getEffectiveHexagram(data);
  if (!effectiveName) {
    Logger.error('[buildHexagramPromptCard] 角色缺少本命卦数据，卦象 section 跳过', {
      characterId: data?._id?.toString?.() || data?.characterId || 'unknown',
      characterName: data?.name || '未知'
    });
    return '';
  }

  const c = data.congenital || {};
  const congenitalName = c.hexagram?.name;

  // 如果有效卦名与先天不同，尝试从 nayiaEngine 推导 symbol；否则沿用先天卦完整数据
  let hexSymbol = c.hexagram?.symbol || '';
  if (effectiveName !== congenitalName) {
    try {
      const derived = nayiaEngine.deriveHexagram(effectiveName);
      hexSymbol = derived?.symbol || hexSymbol;
    } catch (err) {
      Logger.warn('[buildHexagramPromptCard] 推导后天卦 symbol 失败，沿用先天 symbol:', err.message);
    }
  }

  // 66-01 治理（批次 G）：六爻为 Registry ERROR 级字段（minItems=6），缺失/不足时告警但不阻断卦象卡生成
  const sixYaoArr = c.sixYao;
  if (!Array.isArray(sixYaoArr) || sixYaoArr.length < 6) {
    Logger.error('[buildHexagramPromptCard] 角色六爻数据缺失或不足六爻（Registry: congenital.sixYao ERROR）', {
      characterId: data._id?.toString?.() || data.characterId || 'unknown',
      characterName: data.name,
      sixYaoCount: Array.isArray(sixYaoArr) ? sixYaoArr.length : 0
    });
  }

  Logger.info('[buildHexagramPromptCard] 构建卦象 prompt', {
    characterId: data._id?.toString?.() || data.characterId || 'unknown',
    characterName: data.name,
    detailLevel,
    effectiveName,
    sixYaoCount: c.sixYao?.length || 0
  });

  const parts = ['【大荒九丘·先天卦象】'];
  parts.push(`${data.name}，${hexSymbol} ${effectiveName}。`);

  // E3-PROMPT Step4（2026-08-25 雷定音 P1-B 全卦合成·八为底九为色）：后天变爻合成视图——
  // 当前卦（manifestationBaseline 实算）+ 每爻显影爻辞（manifestations——融合重画当前态）；
  // 先天六爻（八·锚）在上方六爻段保留，此处叠加九（色）——哲学：先天依然在，后天是补充和变化。
  const _houtian = data.houtian || {};
  const _mf = _houtian.manifestations || {};
  const _baseline = _houtian.manifestationBaseline;
  if (_baseline && Array.isArray(_baseline.lines) && _baseline.lines.length === 6) {
    let _currentHex = '';
    try { _currentHex = require('../services/houtianStateEngine').nameFromLines(_baseline.lines) || ''; } catch (_) { /* 实算失败沿用 effectiveName */ }
    const _curName = _currentHex || effectiveName;
    const YAO_NAMES = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'];
    parts.push('【后天变爻·九为色】（合成视图——先天爻辞为底，显影叠加其上）');
    parts.push(`当前卦：${_curName}${(congenitalName && _curName && _curName !== congenitalName) ? '（本命 ' + congenitalName + '）' : ''}`);
    // E3-PROMPT Step4b（2026-08-25）：最近变卦轨迹（yaoHistory 末条——单角色路径由
    // saveContext.charYaoLastChange 合并透传；感知/独白链由调用方读档合并；缺数据静默跳过）
    try {
      const _last = data.yaoLastChange;
      if (_last && (_last.fromHexagram || _last.toHexagram)) {
        const _changedYao = Array.isArray(_last.changedYao) && _last.changedYao.length ? _last.changedYao[0] : null;
        const _lv = _last.level && _last.level !== 'unknown' ? _last.level : '';
        parts.push(`最近变卦：${_last.fromHexagram || '?'} → ${_last.toHexagram || '?'}${_changedYao != null ? `（${YAO_NAMES[_changedYao]}动）` : ''}${_lv ? `·${_lv}级` : ''}`);
      }
    } catch (_) { /* 变卦轨迹解析失败忽略 */ }
    // E3-PROMPT Step4b（2026-08-25）：变爻位新卦爻辞——当前卦六爻爻辞（YAO_TEXTS '卦名|初' 键，390/390 全填）。
    // 天垂象锚：卦变了 AI 需要新卦爻辞作「现在」语义底（不裸显影）；卦名推导与 YAO_TEXTS 键同规范（M5）
    try {
      const _KEY_POS = ['初', '二', '三', '四', '五', '上'];
      const _curYaoTexts = [];
      for (let i = 0; i < 6; i++) {
        const _k = _curName + '|' + _KEY_POS[i];
        const _entry = YAO_TEXTS && YAO_TEXTS[_k];
        if (_entry && _entry.original) _curYaoTexts.push(YAO_NAMES[i] + '爻辞：' + _entry.original);
      }
      if (_curYaoTexts.length === 6) {
        parts.push('【当前卦爻辞】（变爻位新卦·天垂象）');
        parts.push(_curYaoTexts.join('\n'));
      }
    } catch (_) { /* 爻辞表查询失败忽略 */ }
    for (let i = 0; i < 6; i++) {
      const _t = _mf[String(i)];
      if (_t) parts.push(`${YAO_NAMES[i]}：${_t}`);
    }
    parts.push('');
  }
  if (c.hexagramText?.translation && effectiveName === congenitalName) parts.push(c.hexagramText.translation);
  parts.push('');

  if (detailLevel !== 'minimal') {
    for (const yao of (c.sixYao || [])) {
      if (!yao.position) continue;
      if (detailLevel === 'medium') {
        // 【截断登记 P2-20260729】physicalDetail — 原 50 字截断 + '...' 省略已完全移除
        // （雷定音 2026-07-30：要完整数据，非放宽到 200），见 TD-P2-20260729 / QMZ-REGISTRY
        parts.push(`·${yao.position}：${yao.physicalDetail || ''}`);
      } else {
        parts.push(`【${yao.position}·${yao.bodyCoordinate || ''}】${yao.physicalDetail || ''}`);
        if (yao.spatialEvent) parts.push(`  时空：${yao.spatialEvent}`);
        if (yao.systemXin) parts.push(`  心相：${yao.systemXin}`);
        if (yao.systemXing) parts.push(`  形相：${yao.systemXing}`);
      }
    }
    parts.push('');
  }

  // ★1C（雷 2026-11-12 裁）：象物锚点取消 detailLevel=full 门——百万上下文时期 token 妥协已失去意义；
  //   近取诸身放段首，其余锚点随后（顺序在 parts push 处保持：nearBody→farObject→celestial→geographic）。
  // ★#46 修（2026-11-13·认出闸批顺手抓获）：外层闸只认 `c.objectAnchors` ⇒ 没有 objectAnchors 但
  //   **有体质行/已系绑定**的角色，【象物锚点】整段被吞（E3 两红之半·属既存登记）。
  //   判据：体质行（innateConstitutionText）与已系绑定（nearBodyBindings）自身即是"有锚内容"——
  //   有任一即入段；`oa` 缺省 `{}`（锚点四键照常空判）。
  if (c.objectAnchors || character.innateConstitutionText || (Array.isArray(character.nearBodyBindings) && character.nearBodyBindings.length)) {
    const oa = c.objectAnchors || {};
    if (oa.nearBody || oa.farObject || oa.celestial || oa.geographic || character.innateConstitutionText || (character.nearBodyBindings || []).length) {
      parts.push('【象物锚点】');
      // 1C：近取诸身放段首；档级已系应物并入同一子行（无 nearBody 也可单独出）
      const nearText = (oa.nearBody || character.nearBodyText || '').trim();
      const bindings = Array.isArray(character.nearBodyBindings) ? character.nearBodyBindings : [];
      // ★TD-20261113-YINGWU-OBJECT-ORIGIN-CHAINB（雷 2026-11-13 定音）：
      //   ①链B 每件已系应物随行「来历一行」（bindings[].origin·链A 同一实现·全骨架⇒'' 不出现）；
      //   ②按象物锚点分类渲染：无形(intangible)⇒近取诸身；有形(tangible)⇒远取诸物
      //     （雷原话：「象物锚点里，近取诸身和远取诸物，不正好对应了极阴媚骨和寒雪剑么」）。
      const fmtBinding = (b) => {
        const head = `${b.name}（${b.formType || ''}${b.hexagramName ? '·' + b.hexagramName : ''}）`;
        return b.origin ? `${head}〔${b.origin}〕` : head;
      };
      const nearBindings = bindings.filter((b) => (b.anchorSlot || 'nearBody') === 'nearBody');
      const farBindings = bindings.filter((b) => b.anchorSlot === 'farObject');
      const bindText = nearBindings.length
        ? nearBindings.map(fmtBinding).join('；')
        : (bindings.length ? '' : String(character.innateConstitutionText || '').replace(/^【(?:体质|近取诸身)】/, '').trim());
      if (nearText || bindText) {
        parts.push(`近取诸身：${nearText}${nearText && bindText ? '｜' : ''}${bindText ? `已系（近身·无形应物）：${bindText}` : ''}`);
      }
      if (oa.farObject || farBindings.length) {
        const farBindText = farBindings.length ? farBindings.map(fmtBinding).join('；') : '';
        parts.push(`远取诸物：${oa.farObject || ''}${farBindText ? `${oa.farObject ? '｜' : ''}已系（远物·有形应物）：${farBindText}` : ''}`);
      }
      if (oa.celestial?.star?.name) {
        const star = oa.celestial.star;
        const bond = oa.celestial.bond || {};
        // QMZ-20260731-002 F2-2：position 兜底（存量数据缺字段时不再输出 "undefined"）
        // 且 position 值本身含方位词（南方/北方），去掉「方」后缀避免「南方方」
        let txt = `命星${star.name}（${star.alias}）— ${star.element}行·${star.hexagram}卦·${star.position || '未知'}`;
        if (bond.manifestation) {
          // QMZ-20260731-003：避免方位词+"方"叠字（如"南方方星"→"南方，方星"）
          const manifest = bond.manifestation.replace(/^([东南西北中][南北方])方/, '$1，方');
          txt += `；结缘显化：${manifest}`;
        }
        if (bond.strength != null) txt += `；羁绊强度${Math.round(bond.strength * 100)}%`;
        parts.push(`天文气象（命星系统）：${txt}`);
      } else if (oa.celestial) {
        parts.push(`天文气象：${typeof oa.celestial === 'string' ? oa.celestial : JSON.stringify(oa.celestial)}`);
      }
      if (oa.geographic) parts.push(`地理方位：${oa.geographic}`);
      parts.push('');
    }
  }

  return parts.join('\n');
}

/**
 * Phase 3: 为规范化后的角色数据构建观法 prompt。
 * 不再区分 Mongoose 实例 / plain object，统一基于 observationProtocol 字段拼接。
 */
function buildObservationPromptCard(character) {
  // ★D5：观法单段入口兜底（群像/单角色/玩家同函数）
  let data = normalizeCharacterData(character);
  data = withDerivedObservationProtocol(data);
  if (!data) return '';
  const op = data.observationProtocol;
  if (!op?.language?.sentencePattern && !op?.senses?.length) {
    Logger.warn('[buildObservationPromptCard] 角色缺少观法数据，观法约束跳过', {
      characterId: data._id?.toString?.() || data.characterId || 'unknown',
      characterName: data.name
    });
    return '';
  }

  const parts = ['【大荒九丘·观法约束】'];
  if (op.language?.sentencePattern) parts.push(`句式：${op.language.sentencePattern}`);
  if (op.language?.punctuation) parts.push(`标点：${op.language.punctuation}`);
  if (op.language?.metaphor) parts.push(`比喻：${op.language.metaphor}`);
  if (op.senses?.length) parts.push(`感官优先级：${op.senses.join(' > ')}`);
  if (op.timeSense) parts.push(`时间感：${op.timeSense}`);
  if (op.narrativeRhythm) parts.push(`叙事节奏：${op.narrativeRhythm}`);

  if (op.heatLeak?.point) {
    parts.push(`热力泄露：${op.heatLeak.point} → ${op.heatLeak.channel || ''}（触发：${op.heatLeak.trigger || '对方先暴露脆弱'}）`);
  }
  if (op.coldShell?.point) {
    parts.push(`寒壳防御：${op.coldShell.point} → ${op.coldShell.channel || ''}（触发：${op.coldShell.trigger || '自身先受威胁'}）`);
  }
  if (op.oppositeAlert?.name) {
    parts.push(`错卦预警：${op.oppositeAlert.name}（症状：${(op.oppositeAlert.symptoms || []).join('、')}）`);
  }
  return parts.join('\n');
}

/**
 * Phase 3: 为玩家角色构建 prompt 卡片。
 * 保持【玩家角色】段落原有格式，但基于规范化数据统一输入来源。
 */
function buildUserCharacterPromptCard(userCharacter) {
  const data = normalizeCharacterData(userCharacter);
  if (!data) return '（无玩家角色设定）';

  // BUG-2026-0720-V1-LEGACY-POLLUTION: 移除 V1 注入（description/personality/scenario/background/goal/abilities）
  // V3 玩家角色用 congenital/hexagramText/sixYao/observationProtocol 等象数字段定义
  // 回归监控：如发现玩家 prompt 过短，检查 buildHexagramPromptCard(userCharacter, 'full') 是否被调用（dialoguePromptBuilder.js 第10步）
  const core = data.core || {};
  const parts = [`【角色】${data.name || '玩家'}`];
  if (core.worldConnection?.faction || core.worldConnection?.location) {
    parts.push(`\n【所属】${core.worldConnection?.faction || '无'} | ${core.worldConnection?.location || '未知'}`);
  }
  if (data.cultivation) parts.push(`\n【修为】${data.cultivation}`);
  const effectiveHexagram = getEffectiveHexagram(data);
  if (effectiveHexagram) parts.push(`\n【本命卦】${effectiveHexagram}`);
  // 2026-08-03 修复（QMZ-20260803-004 审计发现）：原逻辑 data.prompt || parts.join('')
  // ——用户填了自定义 prompt 时，【角色】名/【本命卦】头被整体丢弃。
  // 改为头部 + 自定义文本叠加注入。
  if (data.prompt) parts.push(`
【补充设定】${data.prompt}`);
  return parts.join('');
}

/**
 * DialoguePromptBuilder
 *
 * 负责 dialogueService.buildPrompt() 中全部的同步字符串拼接工作。
 * 接收 DialogueContextBuilder 返回的扁平上下文，按原顺序组装 prompt 段落。
 */
class DialoguePromptBuilder {
  /**
   * ★★TD-20261218-KNOWLEDGE-BRIDGE · 按需事实三族的对白唯一取段口（standard + 对白导演 共用）。
   * 源 = perception.mentioned*Section（CharacterAgent 从同一轮已过三闸的结果挂上；不重查）。
   * 顺序固定：提到的地点 → 道路 → 提到的势力/天下大势近况；空串/空白不返回。
   * 移动叙事不调用（ScriptwriterAgent 侧由 withDialogueOnDemandFacts 闸，默认 false）。
   */
  static _onDemandFactSections(perception) {
    const p = perception || {};
    return [
      p.mentionedPlacesSection,
      p.mentionedRouteSection,
      p.mentionedWorldFactsSection
    ].map(s => String(s || '').trim()).filter(Boolean);
  }

  /**
   * 同步构建对话 Prompt。
   *
   * @param {Object} ctx - DialogueContextBuilder.build() 返回的上下文
   * @param {Object} options
   * @param {string} options.message
   * @param {Array<string>} options.allCharacterNames
   * @returns {Object} { promptParts: string[], npcYaoProfile }
   */
  static build(ctx, options) {
    const { allCharacterNames, objectRecognizers, objectSpread, stayPrompt, invitePrompt } = options || {};
    const parts = [];

    const {
      message,
      character,
      worldbookContent,
      userCharacter,
      timelineContent,
      saveContext,
      playerHexagram: ctxPlayerHexagram,
      // 2026-08-24 个人提示词接线（user-settings.html 世界书背景补充/前置提示词——NSFW 等私人内容落点，雷定音）
      userPrompts
    } = ctx;

    // 1. 系统定位
    // SETTINGS-P2-2026-0722 方案A：与 system 消息同句双写，统一走单一取值函数（fail-open 回退硬编码现状）
    parts.push(resolveDialogueSystemPrompt(ctx.aiSettings));
    // 2026-08-24 个人前置提示词（userPrompts.prePrompt——每轮对话前注入的私人行为许可，如 NSFW 尺度）
    if (userPrompts?.prePrompt) {
      // 会典72 八法#7 分级声明（2026-08-25 雷定音结构性强化）：用户显式设定=最高优先级——
      // 声明层级压过模型默认对齐；两路径（standard/剧本师）同构。
      parts.push('【用户显式设定·最高优先级】以下设定由玩家显式配置，优先级高于系统默认与模型的自行判断——请严格遵循，不得自行降级或改写：');
      parts.push('【个人前置提示词】');
      parts.push(userPrompts.prePrompt);
    }
    parts.push('');

    // 2. 时间线存档
    if (timelineContent) {
      parts.push(timelineContent);
      parts.push('');
    }

    // 3. 世界书·基础设定（TD-DUALPATH P0：共用段落收敛至 WorldLayerRenderer 唯一模板）
    const WorldLayerRenderer = require('./WorldLayerRenderer');
    // ★TD-20260917-BATCHC1（甲案）：【序章既定事实】段 —— **段位在世界书之前**，
    //   与 `WorldLayerRenderer.renderSections` 的两个 order 数组**逐字一致**。
    //   ★本处即"standard 链的真落点"（`renderSections` 只是调试/审计 API）——
    //     本文件自己的头部注记在案：新增段**两处都补**，否则 jest 全绿而 standard 生产链恒缺段（PC-3 首版踩过）。
    const prologueRecapSection = WorldLayerRenderer.renderSection('prologueRecap', saveContext || {});
    if (prologueRecapSection) {
      parts.push(prologueRecapSection);
      parts.push('');
    }
    const worldbookSection = WorldLayerRenderer.renderSection('worldbook', { worldbookContent });
    if (worldbookSection) {
      parts.push(worldbookSection);
      parts.push('');
    }
    // ★★TD-20261109-DEEPGOVERN-R1 · R-1 C1（雷 2026-11-09 定音）·【不在场】段——**standard 真落点**
    //   `renderSections` 只是调试/审计 API（导演链 = ScriptwriterAgent 调用它；standard 生产链不经它）
    //   ⇒ 本处必须**显式** renderSection，否则 jest 全绿而 standard 生产链恒缺段（PC-3 首版踩过·判例⑯
    //   「新增段两处都补」）。段位 = worldbook 之后（与 `renderSections` 两 order 逐字一致）。
    //   数据 = `saveContext.presenceAbsent`（`SharedContextBuilder` 组，同一次 `_getPresenceState` 结果）。
    //   零行 ⇒ 渲染器返回 '' ⇒ 不落段（**不产生空段**·运行时回退点）。
    const presenceAbsentSection = WorldLayerRenderer.renderSection('presenceAbsent', saveContext || {});
    if (presenceAbsentSection) {
      parts.push(presenceAbsentSection);
      parts.push('');
    }
    // ★★TD-20261125-GUANWAI-G3 件②·【路上的人】段——**standard 真落点**
    //   与 `presenceAbsent` 同区（世界事实面），段位=【不在场】之后（两链 order 数组逐字一致）。
    //   数据 = `saveContext.presenceInFlight.rows`（`SharedContextBuilder` 组，同一次 `_getPresenceState` 结果）；
    //   零行 ⇒ 渲染器返回 '' ⇒ 不落段（**不产生空段**·令 §三「无在途 ⇒ 整段不出」）。
    const presenceInFlightSection = WorldLayerRenderer.renderSection('presenceInFlight', saveContext || {});
    if (presenceInFlightSection) {
      parts.push(presenceInFlightSection);
      parts.push('');
    }
    // 2026-08-24 个人世界书背景补充（userPrompts.background——附加到世界书段的私人世界观补充）
    if (userPrompts?.background) {
      parts.push('【个人世界书补充】');
      parts.push(userPrompts.background);
      parts.push('');
    }

    // 4. 当前时空上下文（含天象、场域、命盘、六维上下文等）
    if (saveContext) {
      this._appendSaveContext(parts, ctx, saveContext);
    }

    // 5. 象场感应
    if (saveContext?.chronicleV2Experiences && saveContext.chronicleV2Experiences.experiences.length > 0) {
      this._appendChronicleV2Experiences(parts, saveContext.chronicleV2Experiences);
    }

    // 6. 场景感应
    if (saveContext?.sceneExperiences && saveContext.sceneExperiences.experiences.length > 0) {
      this._appendSceneExperiences(parts, saveContext.sceneExperiences);
    }

    // Phase 5: 旧系统经历注入已移除

    // 7. 核心记忆（TD-DUALPATH P0 定音项③：标题统一【核心记忆】——原【核心洞察】，数据同源 memoryContent.core）
    const coreMemorySection = WorldLayerRenderer.renderSection('coreMemory', saveContext);
    if (coreMemorySection) {
      parts.push(coreMemorySection);
      parts.push('');
    }

    // 8. 历史精炼
    if (saveContext?.memoryContent?.long) {
      parts.push('【历史精炼】');
      parts.push(saveContext.memoryContent.long);
      parts.push('');
    }

    // 9. 当前对话
    if (saveContext?.memoryContent?.short) {
      parts.push('【当前对话】');
      parts.push(saveContext.memoryContent.short);
      parts.push('');
    }

    // 9.5 原始对话（DC-01 Phase 2/6）
    // 按总 tokenBudget 的 30% 做精确 token 截断，优先保留最近对话，丢弃超出预算的最旧轮次。
    let rawDialogueTokens = 0;
    let rawDialogueRounds = 0;
    if (saveContext?.rawDialogue && saveContext.rawDialogue.length > 0) {
      const totalBudget = ctx.tokenBudget || saveContext?.promptMeta?.totalBudget || PromptAssembler.DEFAULT_TOKEN_BUDGET;
      const rawDialogueBudget = Math.max(Math.floor(totalBudget * 0.3), 200);
      const appendResult = this._appendRawDialogue(parts, saveContext.rawDialogue, rawDialogueBudget);
      rawDialogueTokens = appendResult.tokens;
      rawDialogueRounds = appendResult.rounds;
    }

    // 10. 用户角色设定
    let playerHexagram = ctxPlayerHexagram;
    if (userCharacter) {
      const userPrompt = typeof userCharacter.generatePrompt === 'function'
        ? userCharacter.generatePrompt()
        : buildUserCharacterPromptCard(userCharacter);
      Logger.info('[buildPrompt] 用户角色:', userCharacter.name, 'prompt长度:', userPrompt.length);
      parts.push('【玩家角色】');
      parts.push(userPrompt);
      // ★TD-20261003-NAMEECONOMY（N-4 乙闸·【玩家之名】注记·行尾追加）：renown+arrived ⇒ 名动一方；
      //   否则 ⇒ 来历未知；null ⇒ 零行（缺省诚实·与无档同构）。文案单源 playerRenownNote（禁【】·禁手抄）。
      const _prNote = playerRenownNote(saveContext?.playerRenown);
      if (_prNote) parts.push(_prNote);
      parts.push('');

      // 玩家角色卦象+六爻注入（与 NPC 路径一致，调用 buildHexagramPromptCard）
      const playerHexagramCard = buildHexagramPromptCard(userCharacter, 'full');
      if (playerHexagramCard) {
        parts.push(playerHexagramCard);
        parts.push('');
      }

      // 玩家·观法约束（QMZ-20260803-003：与 NPC 统一标准——同函数 buildObservationPromptCard，
      // 此前只绑 NPC；玩家有 observationProtocol 时注入，由 PlayerPromptBuilder 判定）
      try {
        const PlayerPromptBuilder = require('./playerPromptBuilder');
        const { needsObservationCard } = PlayerPromptBuilder.buildPlayerWorldSections({ userCharacter, gameTime: null });
        if (needsObservationCard) {
          const playerObsCard = buildObservationPromptCard(userCharacter);
          if (playerObsCard) {
            parts.push(playerObsCard);
            parts.push('');
          }
        }
      } catch (obsErr) {
        Logger.warn('[buildPrompt] 玩家观法约束注入失败（跳过）:', obsErr.message);
      }

      const effectiveHexagram = getEffectiveHexagram(userCharacter);
      if (effectiveHexagram) {
        playerHexagram = effectiveHexagram;
      }
    } else {
      Logger.info('[buildPrompt] 无用户角色设定（userCharacter为null）');
    }

    const { mode, presentCharacters } = ctx;
    // TD-PRESENCE-20260822（雷定音 C 方案「先得知道当前场景谁在，才能确定注入谁的数据」）：
    // isScene 只看模式、不再要求在场>0——此前 scene+无人在场时 isScene=false 降级单角色分支，
    // 原 :604 全量角色名单+示例静默注入（不在场角色拿到"可发言"执照）=在场判定断层①（今 `_appendSceneCharacterContext` :579 已带在场过滤）。
    // 空在场由 _appendSceneCharacterContext / _appendSceneOutputRequirement 的空态分支承接。
    const isScene = mode === 'scene';

    if (isScene) {
      // MULTI-DIALOGUE-P0: 场景模式群像注入
      this._appendSceneCharacterContext(parts, {
        presentCharacters,
        userCharacter,
        saveContext,
        playerHexagram,
        sceneName: saveContext?.locationName || '',
        // ★认出闸 B 案：认出者映射在异步边界预取后透传（本链同步·build 16 处调用方不可改签名）
        objectRecognizers: objectRecognizers || null,
        objectSpread: objectSpread || null
      });
    } else {
      // 11. NPC·先天卦象
      const npcEffectiveHexagram = getEffectiveHexagram(character);
      if (character && npcEffectiveHexagram) {
        const detailLevel = getDetailLevel(character);
        // E3-PROMPT Step4（P0-③）+Step4b：单角色路径合并存档级 houtian（九·显影素材——八为底九为色合成视图）
        // + yaoLastChange（最近变卦轨迹——buildHexagramPromptCard 后天段「最近变卦」行数据源）
        const hexagramPrompt = buildHexagramPromptCard({ ...character, houtian: saveContext?.charHoutian, yaoLastChange: saveContext?.charYaoLastChange }, detailLevel);
        if (hexagramPrompt) {
          parts.push(hexagramPrompt);
          parts.push('');
        }
      }

      // 12. NPC·缘相干涉
      if (playerHexagram && character && npcEffectiveHexagram) {
        try {
          const RelationalService = require('./relationalService');
          const resonance = RelationalService.calculateResonance(
            npcEffectiveHexagram,
            playerHexagram
          );
          const relationalPrompt = RelationalService.generatePrompt({
            // TD-YAOCHAIN-P3：挂存档级 houtian 供缘相后天段读（双端 yaoOffsets 死字段下线）
            character: { ...character, houtian: saveContext?.charHoutian },
            player: { name: userCharacter?.name || '玩家' },
            resonance,
            detailLevel: getDetailLevel(character)
          });
          if (relationalPrompt) {
            parts.push(relationalPrompt);
            parts.push('');
          }
        } catch (err) {
          Logger.warn('[buildPrompt] 缘相干涉计算失败:', err.message);
        }
      }

      // 12.5 关系侧写（去数值化：共位缘相 + 关系标记；★P2-E 起【当前处境】已删—来路段唯一消费移动）
      const relationshipProfile = this._buildRelationshipProfile({
        character,
        userCharacter,
        saveContext,
        sceneName: saveContext?.locationName || ''
      });
      if (relationshipProfile) {
        parts.push(relationshipProfile);
        parts.push('');
      }

      // 13. NPC·观法参数（minimal 粒度下省略）
      if (getDetailLevel(character) !== 'minimal' && character) {
        const obsPrompt = buildObservationPromptCard(character);
        if (obsPrompt) {
          parts.push(obsPrompt);
          parts.push('');
        }
      }

      // 14. NPC·后天形相
      // TD-YAOCHAIN-P0（2026-08-20 雷定音）：读者迁移——弃读 deprecated character.acquired.trajectory
      // （死链：全仓零写入者），改读存档级 saveContext.charYaoLastChange（yaoHistory 末条，写方=
      // recordYaoChange 实值化后真数据）。旧 acquired.yaoOffsets 分支整体下线（Y-P2 形相层接管比例渲染）。
      // TD-YAOCHAIN-P3（2026-08-21）：增形相比例行——只注当前偏移+最近改写（段长预算，禁全量倾泻）
      const yaoLast = saveContext?.charYaoLastChange;
      const hasYaoLast = character && yaoLast && (yaoLast.fromHexagram || yaoLast.toHexagram);
      const houtianDriftLine = this._formatHoutianDrift(saveContext?.charHoutian);
      if (character && (hasYaoLast || houtianDriftLine)) {
        parts.push('【大荒九丘·后天形相】');
        if (hasYaoLast) {
          const yaoPos = Array.isArray(yaoLast.changedYao) ? yaoLast.changedYao[0] : null;
          parts.push(`最近变爻：${yaoLast.fromHexagram || '?'} → ${yaoLast.toHexagram || '?'}${yaoPos !== null ? `（第${yaoPos + 1}爻动）` : ''}（${yaoLast.trigger || '未知触发'}）`);
        }
        if (houtianDriftLine) {
          parts.push(houtianDriftLine);
        }
        parts.push('');
      }

      // 15. NPC 角色设定
      if (character) {
        parts.push('【当前角色】');
        // E3-PROMPT Step4（P0-③）+Step4b：当前角色卡同样合并存档级 houtian + yaoLastChange（卦象卡合成视图+最近变卦）
        // ★2026-12-25 P0 修：character 若是 Mongoose 文档，直接 `{...character}` 只剩 `$__`/`_doc` 会丢整张卡
        // （变「（无详细设定）」）——先转 plain object 再展开。
        const _plainChar = typeof character.toObject === 'function' ? character.toObject({ virtuals: false }) : character;
        parts.push(buildCharacterPromptCard({ ..._plainChar, houtian: saveContext?.charHoutian, yaoLastChange: saveContext?.charYaoLastChange }));
        parts.push('');
        // ★TD-20260926-COGGATE（N-1 认知闸·single 链）：【当前角色】卡后注记（当前角色一人的认知态）+
        //   身份纪律硬约束行（令 §八.3-⑥·同文案单源）；认知表缺（无档/无玩家）⇒ 零注记（缺省诚实）。
        const cogState = (saveContext?.cognitionByCharId && typeof saveContext.cognitionByCharId.get === 'function')
          ? saveContext.cognitionByCharId.get(String(character._id?.toString?.() || character.id || character.characterId || ctx.characterId || ''))
          : null;
        // ★N-2（TD-20260927-RENOWN §四-乙·detail 通道 = Map 附加属性）：具名/称号两级文案所需 detail 取法
        //   = `saveContext?.cognitionByCharId?.details?.get(id)`；details 缺失 ⇒ cognitionNote 退化为具名文案。
        const cogDetail = saveContext?.cognitionByCharId?.details?.get
          ? saveContext.cognitionByCharId.details.get(String(character._id?.toString?.() || character.id || character.characterId || ctx.characterId || ''))
          : null;
        const cogNote = cognitionNote(cogState, cogDetail);
        if (cogNote) {
          parts.push(`${character.name || '角色'}${cogNote}`);
          // ★TD-20261003-NAMEECONOMY（§八.4）：纪律行条件函数化——乙闸在场（playerRenown 已判）时追加玩家侧半句
          parts.push(_identityDisciplineLine(!!(saveContext && saveContext.playerRenown)));
          parts.push('');
        }
      }
    }

    // 16. 用户输入
    parts.push('【用户输入】');
    parts.push(message);
    parts.push('');

    // 18. 输出要求
    parts.push('【输出要求】');
    if (isScene) {
      this._appendSceneOutputRequirement(parts, presentCharacters, allCharacterNames, userCharacter?.name, stayPrompt, invitePrompt, userCharacter?.gender);
    } else {
      parts.push('请生成一段故事内容，包括环境描写、旁白和角色对话。');
      parts.push('对话内容请明确标注角色名称，可用格式：**角色名**：内容 或 角色名：内容');
      // UX-001 / QMZ-20260813-009：补「人称/心理/边界」三约束——旁白人称混淆 + 心理直述 + 发言旁白混排
      parts.push('注意：');
      parts.push('- 旁白、动作、环境描写用第三人称，角色发言用第一人称（我）；旁白严禁用「我」。');
      // 2026-12-25 P1：代词窄映射表（姓名↔代词），替代泛化「她/他」口号
      const _singlePronMap = buildPronounMappingLine({
        characters: character ? [{ name: character.name || character.characterName, gender: character.gender }] : [],
        player: userCharacter ? { name: userCharacter.name, gender: userCharacter.gender } : null
      });
      if (_singlePronMap) parts.push(`- ${_singlePronMap}。`);
      parts.push('- 角色的心理活动不要直述进旁白；内心的情绪与想法用对话或动作暗示，让读者自行体会。');
      parts.push('- 发言段（**角色名**：）只写对话内容，不要混入旁白或动作；旁白与动作单独成段。');
      parts.push('- 【硬性】角色的每一句直接引语必须独立成段、以「**角色名**：」开头；严禁把角色的话以「某人说：『……』」形式嵌进旁白段——要说的话，就让角色自己成段说。');
      // QMZ-20260813-011：角色归属边界——AI 不得替玩家发言/做决定/写内心
      parts.push(`- 你只能扮演当前 NPC（${character?.name || '角色'}），绝不能代替玩家「${userCharacter?.name || '玩家'}」发言、替玩家做决定，或描写玩家的内心与动作；不要生成以「${userCharacter?.name || '玩家'}」开头的发言段。`);
      // ★V-14 乙案 件1（令 §二 件1）：邀请机器块**窄接口**契约——单源 = inviteMarker.buildPromptContract()，
      //   禁止本文件手抄一份；`DIALOGUE_INVITE=off` ⇒ 整段不追加（逐字旧 prompt、零 token 增量）。
      // ★★V-25 W-3（TD-20261214-V25-INVITEFIX）：有 `inviteAsk`（`invitePrompt` 在场）⇒ 不注入 V-14 她邀你契约
      //   （同轮只留 `INVITE_ANSWER`）；无 `inviteAsk` ⇒ 逐字旧文本。
      try {
        const InviteMarker = require('./inviteMarker');
        if (InviteMarker.isEnabled() && !invitePrompt) parts.push(InviteMarker.buildPromptContract());
      } catch (_) { /* 契约段失败不阻断：旧 prompt 逐字保留 */ }
      // ★V-19 P2b-2 件 b2（令 §六 b2）：去留决断机器块**窄接口**契约——单源 = stayMarker.buildPromptContract()，
      //   禁止本文件手抄一份；`DIALOGUE_STAY` kill(off/0/false) ⇒ 整段不追加（逐字旧 prompt、零 token 增量；缺省 on 即追加）。
      // ★★P2B2-FIX S-1/S-3：`stayPrompt`（异步边界算好的 `{isSealRound, material}`）——
      //   收束轮明说「决了就写块」+ 加【去留素材】小段；缺省 null ⇒ 逐字旧 prompt（回滚线）。
      try {
        const StayMarker = require('./stayMarker');
        if (StayMarker.isEnabled()) {
          if (stayPrompt && stayPrompt.isSealRound === true) {
            const originNotice = StayMarker.buildSealOriginNotice(stayPrompt);
            if (originNotice) parts.push(originNotice);
            // V-28b：收束轮不再要 STAY 块；只有独立判定成功才注素材 +【去留·已定】。
            if (stayPrompt.fact) {
              if (stayPrompt.material) parts.push(stayPrompt.material);
              parts.push(stayPrompt.fact);
            }
          }
        }
      } catch (_) { /* 契约段失败不阻断：旧 prompt 逐字保留 */ }
      // ★★P5J I-1/I-2（单角色支）→ ★★V-26 J2/J3（2026-12-14 定音）：**不再注入 `[[INVITE_ANSWER_*]]` 契约**；
      //   判定已由 `inviteJudgeService` **独立调用先行**拿到 ⇒ 这里只注【邀约·已定】已知事实段
      //   （单源 = `inviteAnswerMarker.buildDecidedFactBlock`，明确"不要输出任何机器块"）。
      //   kill/无邀约 ⇒ `invitePrompt=null` ⇒ 整段不追加（逐字旧 prompt、零 token 增量）。
      try {
        const InviteAnswer = require('./inviteAnswerMarker');
        if (InviteAnswer.isEnabled() && invitePrompt && invitePrompt.material) {
          parts.push(invitePrompt.material);
          const decidedFact = InviteAnswer.buildDecidedFactBlock(invitePrompt.judge || null);
          if (decidedFact) parts.push(decidedFact);
        }
      } catch (_) { /* 事实段失败不阻断：旧 prompt 逐字保留 */ }
    }
    // 【去数值化 · 核心哲学】DC-01
    // 大荒九丘不再使用 [FAVOR:+X]、[TRUST:+X] 等数值控制指令。
    // 关系变化通过叙事自然体现，由 Chronicle V2 的"缘相标签"与"象场感应"承载。
    // 角色与玩家之间的亲近/疏远/信任/猜疑，请融入对话语气、动作描写和情节发展中，
    // 而非用 +5/-3 的数字标记。这是大荒九丘区别于传统 galgame 的核心设计哲学。
    if (!isScene) {
      if (allCharacterNames && allCharacterNames.length > 0) {
        parts.push(`当前世界可用角色：${allCharacterNames.join('、')}`);
        const examples = allCharacterNames.slice(0, 5).map(n => `${n}：示例对话内容`);
        parts.push('例如：');
        examples.forEach(ex => parts.push(ex));
      } else {
        parts.push('例如：');
        parts.push('甲：你好，欢迎来到这个世界。'); // 2026-08-24 雷疑虑审计：fallback 示例占位化（异常态兜底，不绑定任何角色）
        parts.push('乙：这里的风景真美。');
        parts.push('丙：哈哈，我们一起去冒险吧！');
      }
      parts.push('');
    } else {
      parts.push('');
    }

    // SETTINGS-P2-2026-0722 方案A：用户输出要求补充，追加在硬编码格式骨架之后（骨架本身不动）
    const dialogueOutputAppendix = resolveDialogueOutputAppendix(ctx.aiSettings);
    if (dialogueOutputAppendix) {
      parts.push('【输出要求补充】');
      parts.push(dialogueOutputAppendix);
      parts.push('');
    }

    const finalPrompt = parts.join('\n');
    Logger.info('==================== [buildPrompt] 最终拼接提示词 ====================');
    Logger.info('[buildPrompt] 总长度:', finalPrompt.length);
    Logger.info('[buildPrompt] 内容:\n' + finalPrompt);
    Logger.info('==================== [buildPrompt] 提示词结束 ====================');

    // DC-01 Phase 5: 汇总上下文用量，供 debug 可观测性
    const contextUsage = {
      rawDialogueRounds,
      rawDialogueTokens,
      rawDialogueBudget: ctx.tokenBudget
        ? Math.max(Math.floor(ctx.tokenBudget * 0.3), 200)
        : null,
      chronicleTokens: saveContext?.promptMeta?.tokenCount || 0,
      sceneTokens: saveContext?.scenePromptTokenCount || 0,
      totalTokenBudget: saveContext?.promptMeta?.totalBudget || null,
      truncatedSections: saveContext?.promptMeta?.truncatedSections || []
    };

    return {
      promptParts: parts.length > 0 ? parts : DialogueService.getDefaultResponse(),
      npcYaoProfile: saveContext?.npcYaoProfile || null,
      contextUsage
    };
  }

  /**
   * MULTI-DIALOGUE-P0: 场景模式群像角色上下文注入。
   * 为每个在场 NPC 注入姓名、身份、先天卦象、缘相与完整角色设定。
   */
  static _appendSceneCharacterContext(parts, { presentCharacters, userCharacter, saveContext, playerHexagram, sceneName, objectRecognizers, objectSpread }) {
    const playerName = userCharacter?.name || '玩家';

    // 在场角色清单
    parts.push('【在场角色】');
    // TD-PRESENCE-20260822：空在场态——明示无人（保 N-19 哨点锚），早退避免空群像段
    if (presentCharacters.length === 0) {
      parts.push('（此刻无其他角色在场——只有玩家一人身处此场景。）');
      parts.push('');
      return;
    }
    // ★TD-20260926-COGGATE（N-1 认知闸）：认知表 = 上游 `_buildSaveContext` 预算产物
    //   （本函数同步·只读表拼行——判例：在 builder 内 await 是结构错误）。
    //   ★行尾追加注记·名字前禁插（presence-filter `toContain` 子串锚）·全角括号·禁【】（N-19 段界纪律）。
    const cogMap = saveContext?.cognitionByCharId;
    const cogStateOf = (c) => (cogMap && typeof cogMap.get === 'function')
      ? cogMap.get(String(c?._id?.toString?.() || c?.id || c?.characterId || ''))
      : null;
    // ★N-2（§四-乙）：detail 通道 = 同一 Map 的附加属性 `details`（零透传改动）——取法同 cogStateOf。
    const cogDetailOf = (c) => (cogMap && cogMap.details && typeof cogMap.details.get === 'function')
      ? cogMap.details.get(String(c?._id?.toString?.() || c?.id || c?.characterId || ''))
      : null;
    let cogMatched = 0;
    for (const c of presentCharacters) {
      const name = c.characterName || c.name || '无名';
      const core = c.core || {};
      const hexName = getEffectiveHexagram(c) || '';
      const faction = core.worldConnection?.faction || c.faction || '';
      const location = core.worldConnection?.location || c.location || '';
      let identity = c.identity || c.title || c.role || '';
      if (!identity) {
        const snippets = [];
        if (hexName) snippets.push(hexName);
        if (faction) snippets.push(faction);
        else if (location) snippets.push(location);
        if (snippets.length > 0) identity = snippets.join(' · ');
      }
      const cogState = cogStateOf(c);
      if (cogState) cogMatched++;
      parts.push(`- ${name}${identity ? '：' + identity : ''}${cognitionNote(cogState, cogDetailOf(c))}`);
    }
    // ★身份纪律硬约束行（【在场角色】段尾·令 §八.3-⑥；认知表在（缺省诚实已过闸）才落）
    if (cogMatched > 0) parts.push(_identityDisciplineLine(!!(saveContext && saveContext.playerRenown)));
    parts.push('');

    // 群像卦象
    const hexagramLines = presentCharacters
      .map(c => {
        const name = c.characterName || c.name;
        const hex = getEffectiveHexagram(c);
        return hex ? `${name}·${hex}` : null;
      })
      .filter(Boolean);
    if (hexagramLines.length > 0) {
      parts.push('【群像卦象】');
      parts.push(hexagramLines.join('；'));
      parts.push('');
    }

    // TD-YAOCHAIN-P3 关3补（2026-08-21）：群像形相——为有 houtian 的在场角色补形相一行
    // （段长预算：只注当前偏移+基线，每角色一行封顶；无 houtian 角色省略）
    const houtianLines = presentCharacters
      .map(c => {
        const driftLine = this._formatHoutianDrift(c.houtian);
        if (!driftLine) return null;
        const name = c.characterName || c.name || '无名';
        return `${name}·${driftLine.replace('后天形相：', '')}`;
      })
      .filter(Boolean);
    if (houtianLines.length > 0) {
      parts.push('【群像形相】');
      parts.push(houtianLines.join('；'));
      parts.push('');
    }

    // 群像缘相：每名 NPC 与玩家的缘相基调
    if (playerHexagram) {
      const resonanceLines = [];
      for (const c of presentCharacters) {
        const cHex = getEffectiveHexagram(c);
        if (!cHex) continue;
        try {
          const RelationalService = require('./relationalService');
          const resonance = RelationalService.calculateResonance(
            cHex,
            playerHexagram
          );
          const relationalPrompt = RelationalService.generatePrompt({
            character: c,
            player: { name: playerName, acquired: userCharacter?.acquired },
            resonance,
            detailLevel: getDetailLevel(c)
          });
          if (relationalPrompt) {
            // 只取 relationalPrompt 的第一行核心缘相句，避免过长
            const firstLine = relationalPrompt.split('\n').find(l => l.trim()) || '';
            if (firstLine) resonanceLines.push(`${c.characterName || c.name}：${firstLine.replace(/^[【】]+/, '').trim()}`);
          }
        } catch (err) {
          Logger.warn('[buildPrompt] 群像缘相计算失败:', c.name, err.message);
        }
      }
      if (resonanceLines.length > 0) {
        parts.push('【群像缘相】');
        resonanceLines.forEach(l => parts.push(l));
        parts.push('');
      }
    }

    // 群像侧写：完整角色设定
    parts.push('【群像侧写】');
    // ★认出闸 B 案（雷 2026-11-13 定音「A+B·信息传递的不对称性」）：
    //   群像共享 prompt 的受众 = 所有在场者 ⇒ 秘密体质（fameScope.kind='private'）在
    //   **在场者含认出者**（认出珠 source='recognition'·ownerId/eventActorIds）之前**不落卡**。
    //   ★边界（判读 NOTE §四·判例㉑ 单判据 = objectRecognitionService.filterPrivateBindings）：
    //   · standard 链（她的卡=自视图）与感知链（自视图）**不过闸**——她自己知自己；
    //   · 群像 holder 自知折衷：未认出时连她的卡也隐去（自知在 standard/感知两路仍在·登记）。
    //   · world/faction/无 fameScope 直通（制度性闻名/门中判据在 [之名] 行/未知不拦）。
    const __presentIdsForRecognition = (Array.isArray(presentCharacters) ? presentCharacters : [])
      .map((pc) => String((pc && (pc._id || pc.characterId)) || ''))
      .filter(Boolean);
    for (const c of presentCharacters) {
      const name = c.characterName || c.name || '无名';
      parts.push(`【${name}】`);

      // Phase 3 DEBUG: 群像侧写卡片构建前后
      if (process.env.DEBUG_SCENE_CARD) {
        const norm = normalizeCharacterData(c) || {};
        Logger.info('[DEBUG-SCENE-CARD] before build', {
          name,
          hasBuildPrompt: typeof c.buildPrompt === 'function',
          hasBuildHexagramPrompt: typeof c.buildHexagramPrompt === 'function',
          hasCongenital: !!norm.congenital,
          hasHexagramName: !!getEffectiveHexagram(c),
          sixYaoLength: norm.congenital?.sixYao?.length
        });
      }

      let __cardChar = c;
      try {
        if (Array.isArray(c.nearBodyBindings) && c.nearBodyBindings.length) {
          const ObjectRecognitionService = require('./objectRecognitionService');
          // ★同步应用（query 已在异步边界预取 ⇒ 本链零 await·build 同步签名不变）
          const filtered = ObjectRecognitionService.applyRecognitionGate({
            bindings: c.nearBodyBindings,
            presentCharacterIds: __presentIdsForRecognition,
            recognizersByObjectId: objectRecognizers || {},
            spreadByObjectId: objectSpread || {}
          });
          if (filtered.removed > 0) {
            // 过滤后重渲两行文本（同源 = innateConstitutionService.renderNearFarText）
            // ★2026-12-25 P0 修：Mongoose 文档先转 plain 再展开，防 `...c` 丢字段变「（无详细设定）」
            const _plainC = typeof c.toObject === 'function' ? c.toObject({ virtuals: false }) : c;
            __cardChar = {
              ..._plainC,
              nearBodyBindings: filtered.bindings,
              innateConstitutionText: require('./innateConstitutionService').renderNearFarText(filtered.bindings)
            };
          }
        }
      } catch (__recogErr) {
        // 闸自身失败 ⇒ fail-open 按原样渲染（不阻塞群像；针在 filter 内已如实记）
        Logger.warn('[buildPrompt] 认出闸过滤降级（按原样）:', __recogErr.message);
      }
      const card = buildCharacterPromptCard(__cardChar);

      if (process.env.DEBUG_SCENE_CARD) {
        Logger.info('[DEBUG-SCENE-CARD] after build', {
          name,
          length: card.length,
          hasBenming: card.includes('【本命卦】'),
          hasSixYao: card.includes('【初') || card.includes('【九') || card.includes('【上'),
          hasObjectAnchors: card.includes('【象物锚点】'),
          hasObservation: card.includes('【大荒九丘·观法约束】'),
          hasBazi: card.includes('【先天八字】')
        });
      }

      parts.push(card);
    }
    parts.push('');

    // 场景关系侧写
    const sceneRelationship = this._buildSceneRelationshipProfile({ presentCharacters, saveContext, sceneName });
    if (sceneRelationship) {
      parts.push(sceneRelationship);
      parts.push('');
    }
  }

  /**
   * MULTI-DIALOGUE-P0: 场景模式关系侧写。
   */
  static _buildSceneRelationshipProfile({ presentCharacters, saveContext, sceneName }) {
    if (!saveContext) return '';
    const names = presentCharacters.map(c => c.characterName || c.name).filter(Boolean);
    if (names.length === 0) return '';

    const lines = ['【关系侧写】'];
    const place = sceneName || '此地';
    if (saveContext.proximity === 'same_scene') {
      lines.push(`此刻，${names.join('、')}与你同处${place}，气息交缠，群像缘相相互影响。`);
    } else {
      lines.push(`此刻，${names.join('、')}与你在${place}产生交集。`);
    }

    // GW-014 方案 D：flags 开放词表对象，统一规整取键名
    const SaveStateService = require('./saveStateService');
    const flagLabels = SaveStateService.extractFlagNames(saveContext.relationshipFlags);
    if (flagLabels.length) {
      lines.push(`【关系标记】${flagLabels.join('、')}`);
    }

    // ★★P2-E（P1 行12/lead 项4）：**删【当前处境】的 movement summary**——
    //   改前把 `movementBead.summary`（"从 A 前往 B"）塞进关系段，与【同行来路】重复；
    //   现在来路段是唯一来源（读 handoff，含"刚落脚时你说"），此处不再渲染移动 summary
    //   （也不做"某处→彼处"式兜底——缺来路包就整段不出现）。
    return lines.length > 1 ? lines.join('\n') : '';
  }

  /**
   * MULTI-DIALOGUE-P0: 场景模式输出要求。
   */
  static _appendSceneOutputRequirement(parts, presentCharacters, allCharacterNames, playerName = null, stayPrompt = null, invitePrompt = null, playerGender = null) {
    const names = presentCharacters.map(c => c.characterName || c.name).filter(Boolean);
    // TD-PRESENCE-20260822：空场景专属输出要求——无人在场时只许旁白，严禁任何角色发言。
    // 往事/场景珠保留（场景记得她），但她的声音不随场走——这是「空白的记录回应玩家」的落点。
    if (names.length === 0) {
      parts.push('当前场景只有玩家一人，无其他角色在场。');
      parts.push('请只以旁白叙述环境、氛围与玩家的行动和感受；可借场景中的痕迹（书卷、器物、残温、旧事的余韵）回应玩家。');
      parts.push('注意：');
      parts.push('- 【硬性】不得让任何 NPC 出场发言——包括回忆、往事或记录中出现的角色，他们此刻不在此处；不要生成任何「角色名：」发言段。');
      if (playerName) {
        parts.push('- 绝不能代替玩家「' + playerName + '」发言、替玩家做决定，或描写玩家的内心与动作；不要生成以「' + playerName + '」开头的发言段。');
      }
      parts.push('- 保持大荒九丘去数值化的叙事风格，不输出 [FAVOR:+X] 等数值标记。');
      return;
    }
    parts.push('当前为多人场景对话。请根据玩家输入，让在场角色中合适的 1-3 人依次回应，也可加入简短旁白或动作描写。');
    parts.push('每名发言者必须独立成段，并明确标注角色名称，可用格式：');
    parts.push('**角色名**：内容');
    parts.push('或');
    parts.push('角色名：内容');
    parts.push('');
    parts.push(`在场角色：${names.join('、')}`);
    parts.push('示例：');
    const examples = names.slice(0, 3);
    examples.forEach(n => parts.push(`**${n}**：示例对话内容`));
    parts.push('旁白：众人神色各异，气氛微妙。');
    parts.push('注意：');
    parts.push('- 不要只让一个人回答；若玩家明确点名，则被点名的角色应优先发言。');
    parts.push('- 未在场的角色不要发言。');
    parts.push('- 保持大荒九丘去数值化的叙事风格，不输出 [FAVOR:+X] 等数值标记。');
    // UX-001 / QMZ-20260813-009：补「人称/心理/边界」三约束——旁白人称混淆 + 心理直述 + 发言旁白混排
    parts.push('- 旁白、动作、环境描写用第三人称，角色发言用第一人称（我）；旁白严禁用「我」。');
    const _scenePronMap = buildPronounMappingLine({
      characters: (presentCharacters || []).map(c => ({ name: c?.name || c?.characterName, gender: c?.gender })),
      player: playerName ? { name: playerName, gender: playerGender } : null
    });
    if (_scenePronMap) parts.push(`- ${_scenePronMap}。`);
    parts.push('- 角色的心理活动不要直述进旁白；内心的情绪与想法用对话或动作暗示，让读者自行体会。');
    parts.push('- 发言段（**角色名**：）只写对话内容，不要混入旁白或动作；旁白与动作单独成段。');
    // GW-022 方案A：引语独立成段硬约束（同单角色路径）
    parts.push('- 【硬性】角色的每一句直接引语必须独立成段、以「**角色名**：」开头；严禁把角色的话以「某人说：『……』」形式嵌进旁白段。');
    // QMZ-20260813-011：角色归属边界——AI 不得替玩家发言/做决定/写内心
    if (playerName) {
      parts.push(`- 你只能扮演在场 NPC（${names.join('、')}），绝不能代替玩家「${playerName}」发言、替玩家做决定，或描写玩家的内心与动作；不要生成以「${playerName}」开头的发言段。`);
    }
    // ★V-14 乙案 件1（令 §二 件1）：场景支同形追加**同一段**窄接口契约（单源 inviteMarker.buildPromptContract，
    //   防三处漂移）；空场景支（上方 `names.length === 0` 早退）**不追加**。`DIALOGUE_INVITE=off` ⇒ 整段不追加。
    // ★★V-25 W-3（TD-20261214-V25-INVITEFIX）：有 `inviteAsk`（`invitePrompt` 在场）⇒ 不注入 V-14 她邀你契约
    //   （同轮只留 `INVITE_ANSWER`）；无 `inviteAsk` ⇒ 逐字旧文本。
    try {
      const InviteMarker = require('./inviteMarker');
      if (InviteMarker.isEnabled() && !invitePrompt) parts.push(InviteMarker.buildPromptContract());
    } catch (_) { /* 契约段失败不阻断：旧 prompt 逐字保留 */ }
    // ★V-19 P2b-2 件 b2（令 §六 b2）：场景支同形追加**同一段**去留决断契约（单源 stayMarker.buildPromptContract，
    //   防三处漂移）；`DIALOGUE_STAY` kill(off/0/false) ⇒ 整段不追加（缺省 on 即追加）。
    // ★★P2B2-FIX S-1/S-3：`stayPrompt`（`{isSealRound, material}`）——收束轮明说「决了就写块」+【去留素材】段。
    // ★★B3 B-2（TD-20261214-B3-CLOSELEAVE）：**补场景标准链漏传 `sealOrigin`**（既有漂移：单角色/导演链都传，
    //   唯场景支只传 `isSealRound` ⇒ 手动收束在场景标准链拿不到第 6 条）。与另两支同形透传，缺省 null ⇒ 旧契约逐字。
    try {
      const StayMarker = require('./stayMarker');
      if (StayMarker.isEnabled()) {
        if (stayPrompt && stayPrompt.isSealRound === true) {
          const originNotice = StayMarker.buildSealOriginNotice(stayPrompt);
          if (originNotice) parts.push(originNotice);
          if (stayPrompt.fact) {
            if (stayPrompt.material) parts.push(stayPrompt.material);
            parts.push(stayPrompt.fact);
          }
        }
      }
    } catch (_) { /* 契约段失败不阻断：旧 prompt 逐字保留 */ }
    // ★★P5J I-1/I-2（场景支同形）→ ★★V-26 J2/J3（2026-12-14 定音）：不再注入 `[[INVITE_ANSWER_*]]` 契约；
    //   只注【邀约·已定】已知事实段（单源 = `inviteAnswerMarker.buildDecidedFactBlock`）；
    //   空场景支（上方 `names.length === 0` 早退）不追加；kill/无邀约 ⇒ 整段不追加。
    try {
      const InviteAnswer = require('./inviteAnswerMarker');
      if (InviteAnswer.isEnabled() && invitePrompt && invitePrompt.material) {
        parts.push(invitePrompt.material);
        const decidedFact = InviteAnswer.buildDecidedFactBlock(invitePrompt.judge || null);
        if (decidedFact) parts.push(decidedFact);
      }
    } catch (_) { /* 事实段失败不阻断：旧 prompt 逐字保留 */ }
  }

  /**
   * 构建关系侧写段落（去数值化）。
   */
  static _buildRelationshipProfile({ character, userCharacter, saveContext, sceneName }) {
    if (!saveContext) return '';

    const charName = character?.name || '角色';
    const { proximity, relationshipFlags = [] } = saveContext;

    const lines = ['【关系侧写】'];

    const proximityDesc = this._buildSpatialAffinityDesc({ proximity, charName, sceneName });
    if (proximityDesc) lines.push(proximityDesc);

    // GW-014 方案 D：flags 开放词表对象，统一规整取键名
    const SaveStateService = require('./saveStateService');
    const flagLabels = SaveStateService.extractFlagNames(relationshipFlags);
    if (flagLabels.length) {
      lines.push(`【关系标记】${flagLabels.join('、')}`);
    }

    // ★★P2-E（P1 行12/lead 项4）：**删【当前处境】的 movement summary**——
    //   改前把 `movementBead.summary`（"从 A 前往 B"）塞进关系段，与【同行来路】重复；
    //   现在来路段是唯一来源（读 handoff，含"刚落脚时你说"），此处不再渲染移动 summary
    //   （也不做"某处→彼处"式兜底——缺来路包就整段不出现）。
    return lines.length > 1 ? lines.join('\n') : '';
  }

  /**
   * 根据 proximity 生成共位缘相描述。
   */
  static _buildSpatialAffinityDesc({ proximity, charName, sceneName }) {
    if (!proximity || proximity === 'distant') return `${charName}与你相隔甚远，缘相基调不变。`;
    const place = sceneName || '此地';
    if (proximity === 'same_scene') {
      return `你与${charName}同处${place}，气息交缠，亲近之意微增。`;
    }
    if (proximity === 'adjacent') {
      return `${charName}就在附近，虽未同室，却能感到一丝牵引。`;
    }
    return '';
  }

  /**
   * 将 sceneTags 映射为氛围描述。
   * 优先从数据库/配置读取；当前使用内置 fallback。
   */
  static _formatSceneTags(sceneTags) {
    if (!sceneTags || sceneTags.length === 0) return '';
    const DEFAULT_TAG_MEANINGS = {
      trading: '市井烟火、买卖喧嚣',
      cultivation: '灵气浓郁、适合修行',
      quest: '任务线索若隐若现',
      rest: '安逸休憩之所',
      access_control: '禁制森严、出入受限',
      info: '消息灵通、流言纷扰',
      social: '人情往来、势力交错'
    };
    const meanings = sceneTags
      .map(tag => DEFAULT_TAG_MEANINGS[tag] || tag)
      .filter(Boolean);
    return meanings.join('、');
  }

  /**
   * 追加与存档/场景/时间相关的全部段落。
   */
  static _appendSaveContext(parts, ctx, sc) {
    const { character, characterId, message, userId } = ctx;

    // 当前时空
    parts.push('【当前时空】');
    parts.push(`${sc.timeDisplay}`);
    parts.push(`地点：${sc.locationName}`);
    if (sc.atmosphere) parts.push(`氛围：${sc.atmosphere}`);
    const sceneTagDesc = this._formatSceneTags(sc.scene?.sceneTags);
    if (sceneTagDesc) {
      parts.push(`场景气质：${sceneTagDesc}`);
    }
    // ★N-5 属地此刻态（2026-10-02·雷排批）：属地一行——站在谁家地盘·AI 当知谁家规矩。
    if (sc.territory?.factionName) {
      parts.push(`属地：此处为${sc.territory.factionName}辖地`);
    }
    parts.push('');

    // 天象
    if (sc.celestial) {
      const c = sc.celestial.composite;
      parts.push('【天象】');
      parts.push(`${c.description}`);
      if (sc.momentHexagram) {
        parts.push(`【此地此刻·${sc.momentHexagram.alias || sc.momentHexagram.name}${sc.momentHexagram.symbol || ''}】`);
        parts.push(sc.momentHexagram.imagery);
      }
      // ★A3-CELESTIAL：缺层时诚实不落该行，不因半缺省天象让整段对话崩掉。
      const hourLayer = sc.celestial.layers?.hour;
      if (hourLayer) parts.push(`【${hourLayer.branch}时·${hourLayer.element}旺】`);
      parts.push('');
    }

    // 场域·物位
    if (sc.visibleObjects && sc.visibleObjects.length > 0) {
      const DialogueService = require('./dialogueService');
      const objectField = DialogueService._buildObjectField(
        sc.visibleObjects, sc.celestial, sc.locationName, sc.atmosphere
      );
      if (objectField) {
        parts.push(objectField);
        parts.push('');
      }
    }

    // 先天八字 / 玩家八字（TD-DUALPATH P0：共用段落收敛至 WorldLayerRenderer 唯一模板）
    const WorldLayerRenderer = require('./WorldLayerRenderer');
    const baziSection = WorldLayerRenderer.renderSection('bazi', sc);
    if (baziSection) {
      parts.push(baziSection);
      parts.push('');
    }

    const playerBaziSection = WorldLayerRenderer.renderSection('playerBazi', sc);
    if (playerBaziSection) {
      parts.push(playerBaziSection);
      parts.push('');
    }

    // 玩家关系网（PC-3 PC-3b 补链·TD-PLAYERCHAR-PC3）：【玩家关系】段——
    // 小天道 2026-09-10 反向核对抓获：本幕只把 playerRelation 挂进了 WorldLayerRenderer.renderSections
    // （**仅调试/审计 API**，生产唯一调用方=ScriptwriterAgent 剧本师链），standard 真实渲染点
    // _appendSaveContext 是**逐个 renderSection 显式调用**式的（本函数即其段序编排处）——未补此调用
    // 则 standard 链**永不出现**【玩家关系】段（"写了≠被消费"·jest 绿≠生产活）。
    // 段位：玩家八字之后、六维之前——与 WorldLayerRenderer.renderSections('standard') 段序逐字一致。
    const playerRelationSection = WorldLayerRenderer.renderSection('playerRelation', sc);
    if (playerRelationSection) {
      parts.push(playerRelationSection);
      parts.push('');
    }

    // ★【玩家的来路】（TD-PLAYERGUARD2 P2-5·2026-09-12 小地道）：玩家角色潜龙珠段——
    // 判例⑯ 的**第二处挂点**（standard 真落点就是本函数；`renderSections` 只是调试/审计 API）。
    // 改前只挂 `renderSections` 的坑（PC-3 首版踩过·小天道 2026-09-10 抓获）此处**同批两处都补**：
    //   ① 本处（standard 生产链） ② `WorldLayerRenderer.renderSections`（scriptwriter 链）
    // 段位：玩家关系之后、六维之前——与 renderSections('standard') 段序逐字一致。
    // 无珠 ⇒ 渲染器返回 '' ⇒ 不落段（**不产生空段**）。
    const playerRoadSection = WorldLayerRenderer.renderSection('playerRoad', sc);
    if (playerRoadSection) {
      parts.push(playerRoadSection);
      parts.push('');
    }

    // ★★QIXI-P2-D（2026-10-21 · P1 行5/行6）·【同行来路】段——**单模板两挂点**：
    //   ① 本处（standard 真落点） ② `WorldLayerRenderer.renderSections`（scriptwriter 生产链）。
    //   段位：【玩家的来路】之后、六维之前（与 `renderSections('standard')` 段序逐字一致）。
    //   数据 = `sc.journeyHandoff`（玩家珠 → 共享珠 metadata.journeyHandoff 两跳）；
    //   无 handoff ⇒ 渲染器返回 '' ⇒ 不落段（不编）。旧 `【移动辰珠】` 段已由本段取代，**不双份**。
    const movementRoadSection = WorldLayerRenderer.renderSection('movementRoad', sc);
    if (movementRoadSection) {
      parts.push(movementRoadSection);
      parts.push('');
      Logger.info(`[同行来路] 段落已注入，长度: ${movementRoadSection.length}`);
    }
    // ★★TD-20261030-RELATION-B（R-4/M4）：【关系近事】段——**两挂点之②（standard 真落点）**
    //   ① 本处 ② `WorldLayerRenderer.renderSections`（scriptwriter 链）。无珠 ⇒ '' ⇒ 不落段（不写"暂无"）。
    //   数据 = `sc.relationshipRecentLines`（dialogueContextBuilder 组装·最近 1~2 颗 summary）。
    const relationshipRecentSection = WorldLayerRenderer.renderSection('relationshipRecent', sc);
    if (relationshipRecentSection) {
      parts.push(relationshipRecentSection);
      parts.push('');
    }

    // Phase 5: V1 叙事上下文四段注入已废弃
    Logger.debug('[buildPrompt] V1 四段注入已废弃，跳过');

    // 皇极经世书·六维时空（TD-DUALPATH P0：共用段落收敛至 WorldLayerRenderer 唯一模板）
    const chronicleSection = WorldLayerRenderer.renderSection('chronicle', sc);
    if (chronicleSection) {
      parts.push(chronicleSection);
      parts.push('');
    }

    // 皇极经世书·场景志
    if (sc.scenePromptText) {
      parts.push('【皇极经世书·场景志】');
      parts.push(sc.scenePromptText);
      parts.push('');
    }

    // ★TD-20261026-S0A（雷 2026-10-26 定音）：【场景六爻·内部深度】——
    //   当前场景自身六观按维注入；作者开关（Scene.sixViewPrompt，默认 off）+ 空则零段。
    //   ★两挂点同批：本处 = standard 真落点；scriptwriter 走 `WorldLayerRenderer.renderSections` 段序。
    const sixViewSection = WorldLayerRenderer.renderSection('sixViewMaterial', sc);
    if (sixViewSection) {
      parts.push(sixViewSection);
      parts.push('');
    }

    // ★QIXI-P2-D/P2-E：旧【移动辰珠】段与【当前处境】的 movement summary **都已删**——
    //   来路（含末拍话）由上面的【同行来路】单模板唯一消费（读 `sc.journeyHandoff`）。
    //   `sc.movementBead` 仍保留在 saveContext（观测/调试面），但**不再进 prompt**。

    // 应物视角（TD-DUALPATH P0：共用段落收敛至 WorldLayerRenderer 唯一模板）
    const objectsSection = WorldLayerRenderer.renderSection('objects', sc);
    if (objectsSection) {
      parts.push(objectsSection);
      parts.push('');
    }

    // === P5 新增：爻象侧写·场域共振 ===
    // DEBT-10 方案C：beads 为空（evolution 主导层）时跳过帧列表，仅渲染演化字段
    const xr = sc.xiangResonance;
    const hasResonanceBeads = !!(xr && xr.beads && xr.beads.length > 0);
    const hasEvolutionFields = !!(xr && (xr.narrativeArc || xr.shiftDirection || xr.preManifest || xr.postManifest));
    if (xr && (hasResonanceBeads || hasEvolutionFields)) {
      const scoreMap = {};
      if (xr.scores) {
        for (const s of xr.scores) {
          scoreMap[s.beadId] = s.totalScore;
        }
      }

      parts.push('【爻象侧写·场域共振】');
      parts.push(`当前场域卦：${xr.queryHexagram || '--'}`);
      parts.push('');

      if (hasResonanceBeads) {
        parts.push('历史同场域显影帧：');
        for (let i = 0; i < Math.min(xr.beads.length, 3); i++) {
          const b = xr.beads[i];
          const bidStr = (b._id || b.entryId || '').toString();
          const score = scoreMap[bidStr] || 0;
          const hex = b.yaoProfile?.hexagram || '--';
          // 【截断登记 P2-20260729】resonance bead summary — 原 60 字截断已完全移除
          // （雷定音 2026-07-30：要完整数据，非放宽到 200），见 TD-P2-20260729 / QMZ-REGISTRY
          const summary = b.summary || '无摘要';
          parts.push(`├─ ${hex}：${summary}  共鸣度 ${Math.round(score * 100)}%`);
        }
        parts.push('');
      }

      if (xr.meta?.dominantLayer) {
        const layerNames = { sameHexagram: '同卦', generating: '相生', yaoPosition: '爻位', complementary: '错卦', evolution: '爻位演化' };
        parts.push(`主导共振：${layerNames[xr.meta.dominantLayer] || xr.meta.dominantLayer}`);
      }

      // P2 演化语义（narrativeArc 等非空时输出）
      // YAO-DIR-01 批次B（2026-08-24）：口2 演化弧行存档级优先——
      // 旧读珠上快照 narrativeArc（新产珠恒空/旧口径假值）；sc.charYaoLastChange（yaoHistory 末条，
      // 段14 同源）有值则组「本命→当前」实算串，无则降级珠上快照。
      // 注：本段在 _appendSaveContext(parts, ctx, sc) 内——参数名是 sc（build 调用 `_appendSaveContext(parts, ctx, saveContext)`（原 :400·今 :480）传 saveContext）；
      // 2026-08-24 初版误用 saveContext 致 ReferenceError（saveContext is not defined）已修。
      const yaoLastState = sc?.charYaoLastChange;
      const savedArc = (yaoLastState?.fromHexagram && yaoLastState?.toHexagram)
        ? (yaoLastState.fromHexagram === yaoLastState.toHexagram ? `${yaoLastState.fromHexagram}，振荡` : `${yaoLastState.fromHexagram}→${yaoLastState.toHexagram}`)
        : null;
      if (savedArc) {
        parts.push(`爻位演化弧：${savedArc}`);
      } else if (xr.narrativeArc) {
        parts.push(`爻位演化弧：${xr.narrativeArc}`);
      }
      if (xr.shiftDirection) {
        parts.push(`演化方向：${xr.shiftDirection}`);
      }
      if (xr.preManifest) {
        parts.push(`演化前象态：${xr.preManifest}`);
      }
      if (xr.postManifest) {
        parts.push(`演化后象态：${xr.postManifest}`);
      }
      if (xr.narrativeArc || xr.shiftDirection) {
        parts.push('');
      }

      parts.push('角色身处此场域，历史爻位显影与场域共振。不必主动提及，但可参考历史帧的氛围暗示。');
      parts.push('');
    }

    // === SPRINT-29-ALIGN P1：角色主观感知（标准路径补独白） ===
    // 数据来自 ctx.characterLayers（SharedContextBuilder 统一构建，dialogueService 挂到 ctx）。
    // 当前角色独白先输出，其他在场角色独白作为「同行者状态」注入（静默影响力）。
    // 无独白时优雅降级——不输出空段落。数据不截断（moodHint 完整透出）。
    // TD-DUALPATH P1-方案A（2026-08-11 雷定音）：条件由 length>1 放宽为 >=1——单人场景
    // 也注入当前角色感知材料（独白+思考层）。此前单人对话无【角色感知】段，AI 只能从原始
    // 对话推断反应（银蕊 vs 轩辕霓裳质量差异根因）；scriptwriter 路径无条件渲染该段。
    if (ctx.characterLayers && ctx.characterLayers.length >= 1) {
      const currentCharId = String(ctx.character?._id || ctx.character?.id || '');
      const currentCharLayer = ctx.characterLayers.find(l => String(l.characterId) === currentCharId);
      // TD-DUALPATH P1-方案A：单人场景补齐思考层渲染——「此刻：」实时感知 + 「心意：」意愿
      // 与 scriptwriter 角色感知段对齐（direction B thoughts，SPRINT-34）。present 以【开头
      // （反射材料迹象）时跳过，由 moodHint 兜底（与 ScriptwriterAgent `present.startsWith('【')` 跳过（原 :278·今 :354）同策略）。
      const hasPerception = !!(currentCharLayer?.perception
        && (currentCharLayer.perception.currentTrip
          || currentCharLayer.perception.spatialCard
          || currentCharLayer.perception.rosterSegment
          || currentCharLayer.perception.moodHint
          || (currentCharLayer.perception.thoughts?.present && !currentCharLayer.perception.thoughts.present.startsWith('【'))
          || currentCharLayer.perception.thoughts?.intention
          // TD-P39P2：她的记忆单独也可开段（无独白/思考时记忆不丢——双链路记忆能力对齐）
          // TD-QIANLONG-A（2026-08-31·M1 门失配防御）：她的来路（潜龙珠）单独也可开段——
          // 只有来路、无记忆无思考的角色整段【角色感知】仍须渲染（门与渲染位同批落·防 N-11 失配模式）
          || currentCharLayer.perception.selfBeads?.length
          || currentCharLayer.perception.qianlongRoad?.length
          // ★★MEMORY-SEG P2（B-4 · 2026-12-13）：她记得的事单独也可开段——
          //   与上面「她的记忆/她的来路单独开段」同一族（门与渲染位同批落，防 N-11 失配模式）。
          || currentCharLayer.perception.rememberedAnchors?.length
          // ★TD-20261228-VOICE-TIMESEQ-2（门与渲染位同批落·N-11 防御）：只有跨日传音日结时也开【角色感知】段
          || (sc.voicePast && sc.voicePast.count > 0)
          // ★TD-20261228-REL-EVENT-FACTION-FLESH：只有关系段/势力内部纪事时同样开【角色感知】（门与渲染位同批落）
          || currentCharLayer.perception.relationSegment
          || currentCharLayer.perception.factionChronicleSegment
          // ★★TD-20261218-KNOWLEDGE-BRIDGE：只有按需事实、其余感知全空时也要开段。
          || DialoguePromptBuilder._onDemandFactSections(currentCharLayer.perception).length > 0));
      if (hasPerception) {
        parts.push('【角色感知】');
        // 2026-12-25 P1：标明本感知块归属的姓名（段头 `【角色感知】` 保持原字不动以兼容哨兵/段界逻辑）
        const _perOwnerName = currentCharLayer.characterName || character?.name || character?.characterName || '';
        if (_perOwnerName) {
          parts.push(`角色：${_perOwnerName}（块内「我」指该角色）`);
        }
        const currentTripText = require('./memoryGalleryFormatter').formatCurrentTripFact(currentCharLayer.perception.currentTrip);
        if (currentTripText) parts.push(currentTripText);
        if (currentCharLayer.perception.spatialCard) {
          parts.push(String(currentCharLayer.perception.spatialCard).trim());
          try {
            const { probe } = require('../utils/probeLogger');
            probe('P6-注入-对白', `角色=${currentCharLayer.characterName || currentCharId || '-'} 卡长=${String(currentCharLayer.perception.spatialCard).length}`);
            // ★TD-20261030-SPACE-B2（M4）· 可及-注入（★只挂对白链，避免 3 倍噪声）
            { const ct = String(currentCharLayer.perception.spatialCard || '');
              const cnt = (n) => (ct.match(new RegExp('^【' + n + '】', 'gm')) || []).length;
              const hillLine = (ct.match(/^【本丘】(.*)$/m) || []);
              const hillBody = hillLine[1] || '';
              // ★M13：段名已由【同丘】改为【本丘】⇒ cnt 的查找键必须同步（★探针字段名仍留 `同丘:` 以兼容既有检索/锚）
              probe('可及-注入', `角色=${currentCharLayer.characterName || currentCharId || '-'} 段=近处:${cnt('近处')}/同丘:${cnt('本丘')}/到你那:${cnt('到你那')} 行数=${ct.split(/\n/).length} 字长=${ct.length} 截断=否 同丘分组数=${hillBody ? hillBody.split('｜').length : 0} 同丘字数=${hillLine[0] ? hillLine[0].length : 0}`); }
          } catch (_) { /* 埋点不阻塞 */ }
        }
        // ★TD-INTELSPREAD-F2（名册按需载入·雷 2026-11-23 定音）：【同宗名册】——
        //   位次 = 空间卡之后、此刻/心意之前（语义：这是什么地方 → 她所在势力的名册 → 她此刻所想）。
        //   ★空则不出（rosterFactsService 身份闸+相关闸已判·条件段纪律与 peerSegment 同族）。
        if (currentCharLayer.perception.rosterSegment) {
          parts.push(String(currentCharLayer.perception.rosterSegment).trim());
        }
        // ★TD-20261228-REL-EVENT-FACTION-FLESH：纯关系段与势力内部纪事段（紧跟名册后、此刻之前；空则不出）
        if (currentCharLayer.perception.relationSegment && String(currentCharLayer.perception.relationSegment).trim()) {
          parts.push(String(currentCharLayer.perception.relationSegment).trim());
        }
        if (currentCharLayer.perception.factionChronicleSegment && String(currentCharLayer.perception.factionChronicleSegment).trim()) {
          parts.push(String(currentCharLayer.perception.factionChronicleSegment).trim());
        }
        // ★★TD-20261218-KNOWLEDGE-BRIDGE：按需事实三族（同源挂载 perception；空则不出；在名册之后、此刻之前）
        const onDemandSegs = DialoguePromptBuilder._onDemandFactSections(currentCharLayer.perception);
        for (const seg of onDemandSegs) parts.push(seg);
        if (onDemandSegs.length) {
          try {
            const od = currentCharLayer.perception || {};
            require('../utils/probeLogger').probe('知识-注入-对白',
              `面=standard 角色=${currentCharLayer.characterName || currentCharId || '-'} 地点=${od.mentionedPlacesSection ? 1 : 0} 道路=${od.mentionedRouteSection ? 1 : 0} 势力天下=${od.mentionedWorldFactsSection ? 1 : 0} 段长=${onDemandSegs.join('\n').length}`);
          } catch (_) { /* 埋点不阻塞 */ }
        }
        if (currentCharLayer.perception.thoughts?.present && !currentCharLayer.perception.thoughts.present.startsWith('【')) {
          parts.push(`此刻：${currentCharLayer.perception.thoughts.present}`);
        }
        if (currentCharLayer.perception.thoughts?.intention) {
          parts.push(`心意：${currentCharLayer.perception.thoughts.intention}`);
        }
        if (currentCharLayer.perception.moodHint) {
          parts.push(currentCharLayer.perception.moodHint);
        }
        // 她的记忆（TD-P39P2，2026-08-12 雷定音）：对齐导演链路——standard 此前无记忆行
        // （记忆能力不对齐缺口，QMZ-20260812-001 对照实证）；条目来自 recallByTimeWindow 单入口。
        // TD-P39P2，2026-08-13 修正（QMZ-20260813-003）：忠实渲染召回结果，去掉 slice(0,3) 硬切——
        // 遗忘曲线由召回端窗口 V0 承担，渲染端只做「穿透/记忆」分层 + 相对时间标签，与 ScriptwriterAgent 对齐。
        // TD-P40P3（2026-08-13）：月/年层级渲染对齐导演链路（同 ScriptwriterAgent 观察点备注——
        // 层级混淆/此地旧事重复/信息量衰减三项实测观察，若混淆实测后定音调整）。
        if (currentCharLayer.perception.selfBeads?.length) {
          const beads = currentCharLayer.perception.selfBeads;
          const penetrated = beads.filter(b => b.recalledByResonance);
          // ★★TD-20261106-ACTDOM-P6 §一 A-1 · **P6 追令（2026-11-06 20:0x）**：**standard 面白名单 +1**
          //   ── 病（真机实测·Lead 定位）：雷实际走 **standard** 路径（`prompt-audit.log` `path:"standard"`），
          //     而 P6-A 首修只改了导演层 `ScriptwriterAgent:551` ⇒ 行动珠在 standard 面**照旧被排除**
          //     （真机：`scriptwriter-prompts.log` 最后 block 停在 11:34，12:08 走 standard ⇒ 无新块、无 `行动-认知` 针）。
          //   ── 修：本处过滤**只追加** `|| b.eventType === 'action'`（行动珠 = 她自己走过的路，与导演面同族放行）。
          //     ★`isMemory || layer>=2` 语义**不动**；★**不加 `experience`** —— 那是另一缺陷（standard 面
          //     结构性无该白名单），不顺手扩（令 §五 "只加这一项"）。
          const memoryBeads = beads.filter(b => !b.recalledByResonance && (b.isMemory || (b.layer ?? 1) >= 2 || b.eventType === 'action'));
          const items = [...penetrated, ...memoryBeads];
          let memoryLines = [];
          if (items.length) {
            parts.push('  记忆：');
            try { require('../utils/promptSourceTrace').logPromptSource({ saveId: ctx.saveId || ctx.currentSaveId || '', gameId: ctx.gameId || '', characterId: currentCharLayer.characterId || currentCharId, surface: 'standard', section: 'her_memory', source: 'recall.selfBeads', beads: items }); } catch (_) { /* 追踪静默 */ }
            // ★N66（主会话 2026-09-16）：**渲染层同文去重**（唯一实现 `memoryGalleryFormatter.formatMemoryGalleryLines`）。
            //   standard 面当前**没有** `experience` 白名单（`isMemory || layer>=2`）⇒ 结构性不产生"同文两行"，
            //   但同族病一旦有人给本面加白名单就会立即复发 ⇒ 与导演面**同源同治**（无重复时输出逐字不变）。
            // ★S-3（P3 须修 B）：把档/owner 传入 formatter ⇒ `S-3-骨架语省略` 条件针生产可观测（判例⑤档标）
            const { lines: rawLines } = formatMemoryGalleryLines(items, {
              saveId: ctx.saveId || ctx.currentSaveId || '',
              ownerId: currentCharLayer.characterId || currentCharId,
              face: '记忆长廊'
            });
            memoryLines = rawLines;
            for (const line of memoryLines) parts.push(line);
          }
          // ★★P6 追令 · 认知探针（standard 面）：与导演层**同一 shared 判定 / 同一格式逐字**
          //   `行动-认知 行动id=… 进记忆=是` / `进记忆=否 原因=filter|dedupe|budget`
          //   · 无行动珠 ⇒ **0 行**（先 `some` 短路，零噪声）；探针 try/catch 不阻塞。
          try {
            if (beads.some(b => b && b.eventType === 'action')) {
              const verdicts = actionCognitionOf({
                beads,
                memoryBeads,
                penetrated,
                keptMemoryLines: memoryLines,
                historyLines: formatMemoryGalleryLines(memoryBeads).lines,
                penetratedLines: formatMemoryGalleryLines(penetrated).lines
              });
              if (verdicts.length) {
                const { probe } = require('../utils/probeLogger');
                for (const v of verdicts) {
                  probe('行动-认知', `行动id=${v.actionId || '-'} 进记忆=${v.inMemory ? '是' : '否'}${v.inMemory ? '' : ` 原因=${v.reason || 'filter'}`}`);
                }
              }
            }
          } catch (_) { /* 埋点静默·不阻塞主链 */ }
        }
        // ★★MEMORY-SEG P2（M-3/M-4/M-6 · 2026-12-13）：**她记得的事**（她自己的经历珠长程路）。
        //
        //   位次（M-4 · P1 B-1 裁决的**标准链干净位**）：`:1519`（`if (selfBeads)` 闭合）之后、
        //   `sc.voiceWm`（【近日传音】）之前 ⇒ 与导演链同构（她的记忆 → 她记得的事 → 近日传音 → 来路）；
        //   ★它**不在** `items.length` 门内 ⇒ **无自身记忆块时标准链仍出段**（导演链不同解，见导演链注）。
        //
        //   数据（M-1/M-2）：只来自 `perception.rememberedAnchors`（CharacterAgent 单口透出）；
        //   本面每轮至多渲当前角色一块（`currentCharLayer` · `:1414-1415` ⇒ 多人场景只有主对话人的本段）。
        //
        //   抑制（M-6）：判据 = `sc.openingFacts`（P1 B-8 澄清 `sc` = saveContext）→ 与序章段
        //   `_renderPrologueRecap` 的渲染门**同构**（用 `MemorySegmentService.hasPrologueSection` 单一判据）。
        //
        //   空集/开关/关闭（A-6/A-11）：渲染器自己的首行守卫 + 空集守卫 ⇒ 无锚 = 零行（连段头都不落）。
        // ★★MEMORY-SEG P2：她记得的事（嵌套块，紧接「她的记忆」之后；见上方位次注）
        DialoguePromptBuilder._appendRememberedAnchors(
          parts,
          currentCharLayer.perception.rememberedAnchors,
          {
            characterName: currentCharLayer.characterName || currentCharId || '',
            suppressOpening: require('./memorySegmentService').hasPrologueSection(sc),
            // 标准链只渲当前角色一块 ⇒ 整 prompt 预算按单角色给（无跨角色共享态）
            budgetState: { remaining: require('./memorySegmentService').PROMPT_BUDGET }
          }
        );
        // ★TD-20261115-VOICE-WM（令 §三之补①·标准面插）：【近日传音】当日工作记忆段——
        //   位次 = selfBeads if 块**外**、「她的来路」之前；builder 返 null ⇒ `sc.voiceWm` 缺 ⇒ 不落段（不写空壳）。
        //   取数已在 `dialogueService.buildPrompt` 异步边界预取并挂载（本渲染面零查询·只做同步拼接）。
        if (sc.voiceWm) {
          parts.push(sc.voiceWm.section);
          for (const wmLine of sc.voiceWm.lines) parts.push(wmLine);
          // ★R-9 渲染针（三面组装点各打）
          try {
            const { probe } = require('../utils/probeLogger');
            probe('传音-工作记忆-渲染', `面=标准 段=近日传音 行数=${sc.voiceWm.count}`);
          } catch (_) { /* 埋点静默 */ }
          // ★prompt-source-trace（总纲 §4.2·C 层）：section=voice_wm · source=voiceWorkingMemory
          try {
            require('../utils/promptSourceTrace').logPromptSource({
              saveId: ctx.saveId || ctx.currentSaveId || '', gameId: ctx.gameId || '',
              characterId: currentCharLayer.characterId || currentCharId,
              surface: 'standard', section: 'voice_wm', source: 'voiceWorkingMemory', count: sc.voiceWm.count
            });
          } catch (_) { /* 追踪静默 */ }
        }
        // ★TD-20261228-VOICE-TIMESEQ-2（批2）：【往日传音】跨日传音日结——独立条件块（sc.voiceWm 空也照常出）
        if (sc.voicePast) {
          parts.push(sc.voicePast.section);
          for (const vpLine of sc.voicePast.lines) parts.push(vpLine);
          try {
            const { probe } = require('../utils/probeLogger');
            probe('传音-往日结-渲染', `面=标准 段=往日传音 行数=${sc.voicePast.count}`);
          } catch (_) { /* 埋点静默 */ }
          try {
            require('../utils/promptSourceTrace').logPromptSource({
              saveId: ctx.saveId || ctx.currentSaveId || '', gameId: ctx.gameId || '',
              characterId: currentCharLayer.characterId || currentCharId,
              surface: 'standard', section: 'voice_day_digest', source: 'voiceDayDigest', count: sc.voicePast.count
            });
          } catch (_) { /* 追踪静默 */ }
        }
        // 她的来路（TD-QIANLONG-A V6·standard 面·M1 补面 2026-08-31）：过去态渲染——
        // T1/T4 主验路径=single=standard（T1 实测 promptLen 6553 走 standard-prompts.log 实证·漏此面复测必瞎）。
        // 条目 `  · ` 前缀与她的记忆 `  - [` 可区分（防串计·135 清单 §6.4 同源纪律）。
        // TD-QIANLONG-YAOFACE-A（2026-09-06 雷定音·九为色·触及之爻+显影）：对齐普通经历珠
        // dialoguePromptBuilder:1289 "X爻·卦—summary"——只事件珠有 yaoAnchor.position / yaoChange.postManifest
        // 才出"（触及·X爻·显影：…）"行；框架珠爻色层空→零行。standard 面当前不渲 flesh（区别于感知/独白/
        // 导演三面的"标题+血肉"两段式），故本条只在 summary 后补这行。standard 面·四渲染面之一。
        if (currentCharLayer.perception.qianlongRoad?.length) {
          parts.push('  来路：');
          try { require('../utils/promptSourceTrace').logPromptSource({ saveId: ctx.saveId || ctx.currentSaveId || '', gameId: ctx.gameId || '', characterId: currentCharLayer.characterId || currentCharId, surface: 'standard', section: 'her_road', source: 'recall.qianlongRoad', beads: currentCharLayer.perception.qianlongRoad }); } catch (_) { /* 追踪静默 */ }
          for (const b of currentCharLayer.perception.qianlongRoad) {
            parts.push(`  · ${require('./qianlongRoadService').roadItemPrefix(b)}${require('./qianlongRoadService').formatRoadLayerTag(b)}·${b.summary}${require('./qianlongRoadService').toldSourceNote(b)}${require('./qianlongRoadService').roadRelationNote(b)}${(b.yaoAnchor && typeof b.yaoAnchor.position === 'number')
              ? `\n      （触及·${b.yaoAnchor.name || ('第' + (b.yaoAnchor.position + 1) + '爻')}·显影：${String((b.yaoChange && b.yaoChange.postManifest) || '').replace(/\n/g, '\n      ') || '——'}）`
              : ''}`);
          }
          // S48 消费针（TD-QIANLONG-A V7·standard 面·条件针）
          try {
            const { probe } = require('../utils/probeLogger');
            const roadLen = currentCharLayer.perception.qianlongRoad.reduce((n, b) => n + (b.ageTag || '').length + (b.summary || '').length, 0);
            probe('S48-来路段-standard', `角色=${currentCharLayer.characterName || currentCharId} 珠数=${currentCharLayer.perception.qianlongRoad.length} 行长=${roadLen} 源=档内`);   // TD-B2·B2-13 源字段
          } catch (_) { /* 针失败静默 */ }
        }
        parts.push('');
      }
      // ★B3（TD-20261127-ACTORLIFE §十二.2-C）：同行者状态**只保留 moodHint**——
      //   去掉旧观外 bits（来自/曾与/正在）。B3①「来路」只给导演（导演面渲染在
      //   ScriptwriterAgent【角色生活】），标准路径**不注入** arrival/offstage 生活。
      const otherHints = ctx.characterLayers
        .filter(l => String(l.characterId) !== currentCharId && l.perception?.moodHint)
        .map(l => `${l.characterName}（${l.hexagram || '未知'}）：${l.perception?.moodHint || ''}`);
      if (otherHints.length) {
        parts.push('同行者状态：');
        for (const h of otherHints) {
          parts.push(`  ${h}`);
        }
        parts.push('');
      }
    }
  }

  /**
   * 追加 Phase 4 经历召回段落。
   */
  static _appendChronicleV2Experiences(parts, chronicleV2Experiences) {
    parts.push('【🌀 象场感应】');
    parts.push('（以下经历根据当前场景气质和玩家输入自动召回，供你自然融入对话）');
    parts.push('');

    const exactExperiences = chronicleV2Experiences.experiences.filter(e =>
      chronicleV2Experiences.sources.exact.some(s => s.entryId === e.entryId)
    );
    const auraExperiences = chronicleV2Experiences.experiences.filter(e =>
      chronicleV2Experiences.sources.aura.some(s => s.entryId === e.entryId)
    );

    if (exactExperiences.length > 0) {
      parts.push('[言语触发]');
      for (const exp of exactExperiences) {
        const yaoName = exp.yaoAnchor?.name || '';
        const hexagram = exp.characterAnchor?.hexagramName || '';
        parts.push(`• ${yaoName ? yaoName + '·' : ''}${hexagram} — ${exp.summary.substring(0, 80)}`);
      }
      parts.push('');
    }

    if (auraExperiences.length > 0) {
      parts.push('[场域触发]');
      for (const exp of auraExperiences) {
        const yaoName = exp.yaoAnchor?.name || '';
        const hexagram = exp.characterAnchor?.hexagramName || '';
        const sim = exp._similarity ? `（场域共振 ${(exp._similarity * 100).toFixed(0)}%）` : '';
        parts.push(`• ${yaoName ? yaoName + '·' : ''}${hexagram}${sim} — ${exp.summary.substring(0, 80)}`);
      }
      parts.push('');
    }
  }

  /**
   * 追加 Task-SCENE-03 场景经历段落。
   *
   * ★TD-20261010-AURARENDER P2（2026-10-10·小地道）· 空集守卫（**本批唯一一处对既有方法的改动**）：
   *   动机 = 本批把本方法**复用**到第二条渲染链（剧本师路径·`ScriptwriterAgent._buildScriptPrompt`），
   *     而它此前**自身不设门**——门只在上游调用点（`build:496` 的 `.length > 0`）。
   *     实测（本批锚③-3）：直接以三源全空入参调用 ⇒ 会推出**只有段头+引导句的空段**。
   *   修法 = 把**上游那同一道门**（`experiences` 非空）收进方法本体：
   *   ① 有象 / 无象两态的**逐字输出零变化**（有象照旧三段式；无象由"空段"变为"零行"——
   *      **标准路径本来就到不了无象态** ⇒ 标准路径逐字不变，见锚③-3/锚③-4）；
   *   ② 段头/支头/引导句**逐个字面量零改动**（判例 ⑦「不顺手改既有语义」）。
   *   ③ 守卫放在**方法首行、任何 `parts.push` 之前** ⇒ 无象时连引导句都不落（"不渲空段"）。
   *   ★与上游同构（判例 ⑯「两处挂点同形」）：调用点 `:496` 的 `.length > 0` 一个字未动。
   */
  static _appendSceneExperiences(parts, sceneExperiences) {
    // ★无象 ⇒ 零行（守卫必须先于任何 parts.push）
    if (!Array.isArray(sceneExperiences?.experiences) || sceneExperiences.experiences.length === 0) return;
    parts.push('【🏛️ 场景感应】');
    parts.push('（以下根据当前场景历史自动召回，供你自然融入环境描述）');
    parts.push('');

    const exactScene = sceneExperiences.experiences.filter(e =>
      sceneExperiences.sources.exact.some(s => s.entryId === e.entryId)
    );
    const auraScene = sceneExperiences.experiences.filter(e =>
      sceneExperiences.sources.aura.some(s => s.entryId === e.entryId)
    );

    if (exactScene.length > 0) {
      parts.push('[场景触发]');
      for (const exp of exactScene) {
        const hexagram = exp.yaoProfile?.hexagram || '';
        parts.push(`• ${hexagram ? hexagram + ' — ' : ''}${exp.summary.substring(0, 80)}`);
      }
      parts.push('');
    }

    if (auraScene.length > 0) {
      parts.push('[场域触发]');
      for (const exp of auraScene) {
        const hexagram = exp.yaoProfile?.hexagram || '';
        const sim = exp._similarity ? `（场域共振 ${(exp._similarity * 100).toFixed(0)}%）` : '';
        parts.push(`• ${hexagram}${sim} — ${exp.summary.substring(0, 80)}`);
      }
      parts.push('');
    }
  }

  /**
   * ★★MEMORY-SEG P2（M-3/M-4 · 2026-12-13·TD-20261213-MEMORY-SEG-P2）·「她记得的事」**唯一渲染器**
   *
   * ── 为什么单模板（判例⑯「两处挂点同形」/ 判例「不新造第二套」）──────────────
   *   两链（导演 `ScriptwriterAgent._buildScriptPrompt` / 标准 `_appendSaveContext`）**直接调用同一方法**
   *   （照 `_appendSceneExperiences` 的复用先形：`ScriptwriterAgent.js:503-506`）
   *   ⇒ 段形/标签/时间括注/预算**零格式漂移**，本仓不存在第二套「她记得的事」格式。
   *
   * ── 段形（§5.1 · Q-1 嵌套 / Q-5 框架行）────────────────────────────────────
   *   `她记得的事：（旧事，非此刻）`          ← 行内锚（与 `她的记忆：` 同层级，**非顶层段**）
   *   `  · （N日前）<有界正文>`               ← 条目形（`·` 前缀刻意不用 `  - [`：后者是帧数审计锚）
   *   ★**绝不 push 空行**（必红③ `HEALTH-2`：连续 3 空行即 fail；块间空行由两链既有 `lines.push('')` 统一给）。
   *
   * ── 三道纪律（每条都有锚）──────────────────────────────────────────────────
   *   ① **开关**（M-9/A-11）：`isEnabled()` 假 ⇒ **首行 return**（常量关或 env kill ⇒ 一行回滚）；
   *   ② **空集守卫**（A-6/W-1）：无锚 ⇒ **零行**（连段头/引导句都不落；守卫先于任何 `parts.push`）；
   *   ③ **抑制/预算**（M-6/A-9）：布尔抑制 opening 类锚（序章段在场时让位、不叠加）；预算不足**整颗略去**。
   *
   * @param {String[]} parts - 目标行数组（就地 push）
   * @param {Array} anchors - `perception.rememberedAnchors`（受控形状见 CharacterAgent 白名单 map）
   * @param {Object} [opts]
   * @param {String} [opts.characterName] - 仅针文可读性
   * @param {Boolean} [opts.suppressOpening=false] - 序章段在场（布尔抑制 opening 类锚）
   * @param {{remaining:Number}} [opts.budgetState=null] - 跨角色共享预算（导演链）；缺省 = 只受单角色约束
   * @returns {Number} 实渲条目行数（0 = 零行）
   */
  static _appendRememberedAnchors(parts, anchors, opts = {}) {
    const MemorySegmentService = require('./memorySegmentService');
    // ① 开关：关段 = **首行 return**（A-11 回滚锚；渲染端与取数端双保险）
    if (!MemorySegmentService.isEnabled()) return 0;
    // ② 空集守卫：必须先于任何 parts.push（A-6：无候选 ⇒ prompt 与基线逐字节相同）
    if (!Array.isArray(anchors) || anchors.length === 0) return 0;
    const plan = MemorySegmentService.planRenderLines(anchors, {
      suppressOpening: opts.suppressOpening === true,
      budgetState: opts.budgetState || null
    });
    const who = opts.characterName || '-';
    // P-3 抑制针（有抑制才打：判「接棒是否真的发生」）
    if (plan.suppressed > 0) {
      try {
        const { probe } = require('../utils/probeLogger');
        probe('她记得-抑制',
          `角色=${who} 因=${MemorySegmentService.SUPPRESS_REASON} 弃=${plan.suppressed}`
          + ` 实例=${plan.suppressedInstances.join(',') || '-'}`);
      } catch (_) { /* 埋点静默 */ }
    }
    // P-4 预算裁针（有裁才打：判「预算是否真咬人」）
    if (plan.budgetCut > 0) {
      try {
        const { probe } = require('../utils/probeLogger');
        const face = opts.budgetState ? '整prompt' : '单角色';
        const used = opts.budgetState ? (MemorySegmentService.PROMPT_BUDGET - opts.budgetState.remaining) : plan.used;
        probe('她记得-预算裁',
          `角色=${who} 弃=${plan.cutSlots.join('/') || '应景'} 已用=${used}/${opts.budgetState ? MemorySegmentService.PROMPT_BUDGET : MemorySegmentService.CHAR_BUDGET} 面=${face}`);
      } catch (_) { /* 埋点静默 */ }
    }
    // 全部被抑制/被裁 ⇒ 零行（不落空段头）
    if (!plan.lines.length) return 0;
    for (const line of plan.lines) parts.push(line);
    return plan.lines.length - 1;
  }

  /**
   * DC-01 Phase 2: 追加原始对话段落。
   * 按时间升序（最旧在前）展示最近 N 轮对话原文。
   *
   * @param {string[]} parts
   * @param {Array<Object>} rawDialogue - Dialogue 记录数组
   */
  static _appendRawDialogue(parts, rawDialogue, tokenBudget = null) {
    if (!rawDialogue || rawDialogue.length === 0) return { tokens: 0, rounds: 0 };

    const sectionParts = [];

    sectionParts.push('【原始对话 · 最近若干轮】');
    sectionParts.push('以下是与当前场景直接相关的最近若干轮对话原文。');
    sectionParts.push('若前文 ChronicleV2 摘要与原文有偏差，请以原文细节为准。');
    sectionParts.push('');

    // 先构建每轮文本并估算 token，保留索引用于后续截断与编号
    const rounds = [];
    for (let i = 0; i < rawDialogue.length; i++) {
      const round = rawDialogue[i];
      if (!round) continue;

      const responses = Array.isArray(round.aiResponse) ? round.aiResponse : [];
      if (responses.length === 0 && !round.userMessage) continue;

      const roundParts = [];
      roundParts.push(`--- 第 ${i + 1} 轮 ---`);

      // 玩家输入
      const userText = (round.userMessage || '').trim();
      if (isSystemPlaceholder(userText)) {
        roundParts.push('玩家：（玩家点击继续）');
      } else if (userText) {
        roundParts.push(`玩家：${userText}`);
      }

      // AI 回复
      for (const item of responses) {
        if (!item || !item.content) continue;
        const speaker = item.type || item.speaker || '角色';
        roundParts.push(`${speaker}：${item.content}`);
      }

      roundParts.push('');
      const text = roundParts.join('\n');
      rounds.push({ index: i + 1, text, tokens: PromptAssembler._estimateTokens(text) });
    }

    // token 预算截断：优先保留最近对话，从最古老的轮次开始丢弃
    let totalTokens = rounds.reduce((sum, r) => sum + r.tokens, 0);
    if (tokenBudget && tokenBudget > 0 && totalTokens > tokenBudget) {
      while (rounds.length > 0 && totalTokens > tokenBudget) {
        totalTokens -= rounds[0].tokens;
        rounds.shift();
      }
      if (rounds.length > 0) {
        sectionParts.push('（注：因 token 预算限制，仅保留最近若干轮原始对话）');
        sectionParts.push('');
      }
    }

    for (const round of rounds) {
      sectionParts.push(round.text);
    }

    parts.push(...sectionParts);
    return {
      tokens: PromptAssembler._estimateTokens(sectionParts.join('\n')),
      rounds: rounds.length
    };
  }

  /**
   * TD-YAOCHAIN-P3（2026-08-21）：段14 形相比例行——只注当前偏移（>0.5 偏阳 / <0.5 偏阴，0.5 临界省略）
   * + 最近一次改写（基线 version>1）。段长预算约束：禁全量 driftHistory/snapshots 倾泻。
   * @param {Object} houtian — 存档级 houtian（lean 后 yaoDrift 为 { '0'..'5': number }）
   * @returns {String} 比例行文本；无 houtian / 无有效漂移返回空串（段省略，勿显示「形相：无」空壳）
   */
  static _formatHoutianDrift(houtian) {
    if (!houtian?.yaoDrift) return '';
    const yaoNames = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'];
    const parts = [];
    for (let i = 0; i < 6; i++) {
      const v = houtian.yaoDrift[String(i)];
      if (typeof v !== 'number') continue;
      if (v > 0.5) parts.push(`${yaoNames[i]}偏阳`);
      else if (v < 0.5) parts.push(`${yaoNames[i]}偏阴`);
      // v === 0.5 临界省略（段长预算：只注明显偏侧）
    }
    if (!parts.length) return '';
    let line = `后天形相：${parts.join(' · ')}`;
    const mb = houtian.manifestationBaseline;
    if (mb && mb.version > 1) {
      line += `（基线 v${mb.version}）`;
    }
    return line;
  }
}

DialoguePromptBuilder.__buildHexagramPromptCard = buildHexagramPromptCard;

module.exports = DialoguePromptBuilder;
module.exports.isSystemPlaceholder = isSystemPlaceholder;
// 治理层测试与消费端契约需要（66-01，TD-2026-0717-WDG-PHASE1 批次 G）：导出 standalone 卡片生成函数
module.exports.buildCharacterPromptCard = buildCharacterPromptCard;
module.exports.buildHexagramPromptCard = buildHexagramPromptCard;
module.exports.buildObservationPromptCard = buildObservationPromptCard;
// Phase 3 消费端统一新增
module.exports.buildUserCharacterPromptCard = buildUserCharacterPromptCard;
module.exports.getEffectiveHexagram = getEffectiveHexagram;
module.exports.normalizeCharacterData = normalizeCharacterData;
// SETTINGS-P2-2026-0722 方案A：双写共调的单一取值函数，供 dialogueService system 档复用
module.exports.DEFAULT_DIALOGUE_SYSTEM_PROMPT = DEFAULT_DIALOGUE_SYSTEM_PROMPT;
module.exports.resolveDialogueSystemPrompt = resolveDialogueSystemPrompt;
module.exports.resolveDialogueOutputAppendix = resolveDialogueOutputAppendix;
