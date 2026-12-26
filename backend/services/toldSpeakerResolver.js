/**
 * toldSpeakerResolver — 告知**讲述者**解析（TD-20261126-TOLDSPEAKER · F-46 · 批1）
 *
 * 纯函数 · 零依赖 · 零 DB · 可单测。两个用途共用同一候选构建（防"同值不同源"）：
 *   ① 辰凝 Prompt：`modelProvider.buildChenCondensePrompt` 渲染【可被告知的人】封闭集；
 *   ② 辰凝写口：`dialogueBeadService` 解析 `heardHint.from` → `settleTold` 的 `toldBy/toldByKind`。
 *
 * 候选口径（施工令 §三 A/B）：
 *   - 由同一 `segments`（`[{speakerId,speakerName,text}]`）去重构建；
 *   - **排除她自己**（speakerId 命中 selfId 或 speakerName 命中 selfName）；
 *   - **排除旁白**（`旁白/旁述/叙述` 或既无 id 又无名 = 无归属信息）；
 *   - 玩家**单列**（`玩家（player）`）；其余角色 `名字（id）`。
 *
 * 解析口径（封闭集 + 甲案·雷 2026-11-26 定音）：
 *   - `from` 命中玩家（玩家/player/玩家角色名/playerIdForTell）⇒ `toldBy=playerIdForTell||'player'`、`'player'`；
 *   - `from` 命中在场角色（name 或 id）⇒ `toldBy=该 id`、`'character'`；
 *   - `from` 不在候选 / 落在她自己 / 旁白 ⇒ `ok:false, reason='speaker_not_offered'`（不猜）；
 *   - 同场同名多角色（或 id/label 与 name 命中不同人）⇒ `ok:false, reason='speaker_ambiguous'`（不取第一人）；
 *   - **甲案**：`from` 缺失时，本场除她以外**只有玩家**一个说话人 ⇒ 玩家；
 *     有多个说话人（或唯一说话人不是玩家）⇒ `ok:false, reason='from_missing_ambiguous'`；
 *     无说话人 ⇒ `ok:false, reason='no_speaker_candidates'`。
 *
 * ★本批只做"谁说的"接线：不做语义检测器、不判真假、不碰 told 八键/hop/offeredFrom。
 */

'use strict';

/** 旁白口径（对齐 `movementNarrative.NARRATION_SPEAKER` / `narrativeLedger` 同族判据） */
const NARRATOR_NAMES = ['旁白', '旁述', '叙述'];
/** 玩家别名（段里玩家通常是 `speakerId:'player'` + `speakerName:'玩家'`） */
const PLAYER_ALIASES = ['玩家', 'player'];
/**
 * 伪 id（P3-4）：`dialogueBeadService._buildSegments`（`:2586`）在真角色 id 缺失时会拿
 * 中文名 / `'npc'` / `part.type` 冒充 `speakerId`——这些**不是真角色 id**，不能落 `toldBy`
 * （`toldBy` 契约要求真 id；宁可漏，也不把"不知道"写成 id）。大小写不敏感。
 */
const PSEUDO_SPEAKER_IDS = ['npc', 'character', 'role', 'narrator', 'narration', 'unknown'];

function _s(v) {
  return (typeof v === 'string') ? v.trim() : '';
}

/** 是否伪 id（含"中文名 = speakerId"形态：见 `_buildSegments` 的 `part.type` 兜底） */
function _isPseudoId(sid, sname = '') {
  const s = _s(sid);
  if (!s) return true;
  if (PSEUDO_SPEAKER_IDS.includes(s.toLowerCase())) return true;
  if (sname && s === _s(sname)) return true;
  return false;
}

/**
 * 是否旁白段：名字/ id 命中旁白词，或**既无 id 又无名**（没有可归属信息 ⇒ 按旁白，不猜）。
 * @param {Object} seg
 * @returns {Boolean}
 */
function _isNarrator(seg) {
  const sid = _s(seg && seg.speakerId);
  const sname = _s(seg && seg.speakerName);
  if (NARRATOR_NAMES.includes(sname) || NARRATOR_NAMES.includes(sid)) return true;
  if (!sid && !sname) return true;
  return false;
}

/**
 * 是否玩家段：`speakerId='player'` / 名字或 id 命中「玩家|player」/ id 命中玩家角色 id。
 * @param {Object} seg
 * @param {String} playerIdForTell
 * @returns {Boolean}
 */
function _isPlayer(seg, playerIdForTell = '') {
  const sid = _s(seg && seg.speakerId);
  const sname = _s(seg && seg.speakerName);
  const pid = _s(playerIdForTell);
  if (sid === 'player') return true;
  if (PLAYER_ALIASES.includes(sname) || PLAYER_ALIASES.includes(sid)) return true;
  if (pid && sid === pid) return true;
  return false;
}

/**
 * 从 segments 构建**可被告知者候选**（去重 · 排除她自己与旁白 · 玩家单列在首）。
 *
 * @param {Object} p
 * @param {Array}  [p.segments=[]] - `[{speakerId, speakerName, text}]`（空白 text 的段不参与）
 * @param {String} [p.selfId='']   - 她自己（角色 id）
 * @param {String} [p.selfName=''] - 她自己（角色名）
 * @param {String} [p.playerIdForTell=''] - 玩家角色 id（写口用；缺省则 candidate.id='player'）
 * @returns {Array<{kind:String,id:String,name:String,label:String,matchIds:String[],matchNames:String[]}>}
 *   无**真** id 的段不构成候选（`toldBy` 契约要求角色 id；伪 id `npc/character/role…` 或
 *   "中文名冒充 id" 一律不算，宁可不给，也不拿名字冒充 id）。
 */
function buildToldCandidates({ segments = [], selfId = '', selfName = '', playerIdForTell = '', playerName = '' } = {}) {
  const selfIdS = _s(selfId);
  const selfNameS = _s(selfName);
  const pid = _s(playerIdForTell);
  const segs = (Array.isArray(segments) ? segments : []).filter(s => s && _s(s.text));

  const candidates = [];
  let player = null;
  const charKeys = new Set();

  for (const seg of segs) {
    const sid = _s(seg.speakerId);
    const sname = _s(seg.speakerName);

    // ① 排除她自己（id 或名字任一命中）
    if ((selfIdS && sid === selfIdS) || (selfNameS && sname === selfNameS)) continue;
    // ② 排除旁白（含无归属信息段）
    if (_isNarrator(seg)) continue;

    // ③ 玩家单列
    if (_isPlayer(seg, pid)) {
      if (!player) {
        // ★W-1（TD-20261226-CHAR-AND-INTEL-FIX）：给玩家候选带来名后缀供模型在 what 转述里写清来源本名；
        //   label 保留「玩家（player）」连续子串不破既有测试锚；matchNames 并集覆盖本名与所有称呼。
        const aliasLow = PLAYER_ALIASES.map((a) => a.toLowerCase());
        const candName = _s(playerName);
        const cleanName = (candName && !aliasLow.includes(candName.toLowerCase())) ? candName : '';
        const matchNames = [];
        for (const nm of ['玩家', 'player', cleanName, sname]) {
          if (nm && !matchNames.includes(nm)) matchNames.push(nm);
        }
        player = {
          kind: 'player',
          id: pid || 'player',
          name: cleanName || '玩家',
          label: cleanName ? `玩家（player）·本名：${cleanName}` : '玩家（player）',
          matchIds: ['player', pid].filter(Boolean),
          matchNames
        };
        candidates.push(player);
      } else {
        // 同场多个玩家段（或名字/ id 形态不同）⇒ 合并别名，不重复计数
        if (sid && !player.matchIds.includes(sid)) player.matchIds.push(sid);
        if (sname && !player.matchNames.includes(sname)) player.matchNames.push(sname);
      }
      continue;
    }

    // ④ 伪 id 不算候选（P3-4）：真 id 缺失时 `_buildSegments` 会拿中文名/`'npc'` 冒充取 id
    //    ⇒ 无真 id 就不能落 toldBy（与上面"有名无 id"同旨：宁可不给候选）。
    if (_isPseudoId(sid, sname)) continue;

    // ⑤ 其余角色（按真 id 去重）
    const key = `id:${sid}`;
    if (charKeys.has(key)) continue;
    charKeys.add(key);
    candidates.push({
      kind: 'character',
      id: sid,
      name: sname || sid,
      label: `${sname || sid}（${sid}）`,
      matchIds: [sid],
      matchNames: sname ? [sname] : []
    });
  }

  return candidates;
}

/**
 * 解析 `heardHint.from` → 讲述者（封闭集 + 甲案）。
 *
 * @param {Object} p
 * @param {Object} [p.heardHint] - `{worth,from,what,stance}`（AI 输出）
 * @param {Array}  [p.segments=[]]
 * @param {String} [p.selfId='']  - 接收方她自己
 * @param {String} [p.selfName='']
 * @param {String} [p.playerIdForTell=''] - 玩家角色 id（解析成功于玩家时优先用它）
 * @returns {{ok:Boolean, toldBy:String, toldByKind:String, reason:String, candidateCount:Number}}
 *   `ok=false` 时 `toldBy/toldByKind` 为空串、`reason` ∈
 *   `speaker_not_offered | speaker_ambiguous | from_missing_ambiguous | no_speaker_candidates`。
 */
function resolveHeardHintSpeaker({ heardHint, segments = [], selfId = '', selfName = '', playerIdForTell = '', playerName = '' } = {}) {
  const candidates = buildToldCandidates({ segments, selfId, selfName, playerIdForTell, playerName });
  const candidateCount = candidates.length;
  const playerCand = candidates.find(c => c.kind === 'player') || null;
  const charCands = candidates.filter(c => c.kind === 'character');
  const pid = _s(playerIdForTell);
  const from = _s(heardHint && heardHint.from);

  const reject = (reason) => ({ ok: false, toldBy: '', toldByKind: '', reason, candidateCount });
  const asPlayer = () => ({ ok: true, toldBy: pid || 'player', toldByKind: 'player', reason: '', candidateCount });

  if (from) {
    // ① 玩家：只在玩家**确为在场候选**时接受（封闭集；否则就是幻觉，宁可不结算）
    if (playerCand) {
      const low = from.toLowerCase();
      const hitPlayer = playerCand.matchIds.some(x => x === from || x.toLowerCase() === low)
        || playerCand.matchNames.some(x => x === from || x.toLowerCase() === low)
        || playerCand.label === from                            // AI 整行照抄（如「玩家（player）」）
        || (!!pid && (from === pid || from.toLowerCase() === pid.toLowerCase()));
      if (hitPlayer) return asPlayer();
    }
    // ② 在场角色（P3-3）：先 **id / label 精确**，再 **name**——
    //    任何一步命中 >1（同名两角色，或 id/label 与 name 分别指向不同候选）⇒ `speaker_ambiguous`，
    //    不静默取第一个（同场同名时"取第一人"就是错归）。
    const idHits = charCands.filter(c => c.matchIds.includes(from) || c.label === from);
    const nameHits = charCands.filter(c => c.matchNames.includes(from));
    const hits = idHits.slice();
    for (const c of nameHits) if (!hits.includes(c)) hits.push(c);
    if (hits.length === 1) {
      return { ok: true, toldBy: hits[0].id, toldByKind: 'character', reason: '', candidateCount };
    }
    if (hits.length > 1) return reject('speaker_ambiguous');
    // ③ 不在候选 / 她自己 / 旁白 ⇒ 拒（不猜）
    return reject('speaker_not_offered');
  }

  // ④ 缺 from（甲案·雷 2026-11-26 定）：只有玩家一个说话人 ⇒ 玩家；其余一律拒。
  if (!candidateCount) return reject('no_speaker_candidates');
  if (candidateCount === 1 && playerCand) return asPlayer();
  return reject('from_missing_ambiguous');
}

module.exports = { buildToldCandidates, resolveHeardHintSpeaker, NARRATOR_NAMES, PLAYER_ALIASES };
