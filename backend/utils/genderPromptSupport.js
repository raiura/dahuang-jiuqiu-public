/**
 * 性别与代词的 prompt 展示辅助（纯函数、零 DB 依赖）
 *
 * 背景（2026-12-25 代词混淆治理 P0/P1）：
 *  - 数据库存的是英文 'male' / 'female' / 'unknown'，直接插值进中文 prompt 是弱信号；
 *  - 栏目标题与归属标签不用性别代词（「她/他」），统一按角色姓名或所在角色块归属；
 *  - 性别以中文短标签显式写入；代词映射只在有明确性别时给出，unknown 不硬造、默认用姓名指代。
 */

function normalizeGender(g) {
  const s = String(g == null ? '' : g).trim().toLowerCase();
  if (s === 'male' || s === 'm' || s === '男' || s === '男性') return 'male';
  if (s === 'female' || s === 'f' || s === '女' || s === '女性') return 'female';
  return 'unknown';
}

/** '男' / '女' / ''（unknown 返回空串，调用方省略该行） */
function genderShort(g) {
  const n = normalizeGender(g);
  return n === 'male' ? '男' : n === 'female' ? '女' : '';
}

/** '他' / '她' / ''（unknown 返回空串，不猜代词） */
function pronounFor(g) {
  const n = normalizeGender(g);
  return n === 'male' ? '他' : n === 'female' ? '她' : '';
}

/**
 * 感知/独白材料中的极简玩家身份锚行（与【玩家说】配套，保留【玩家说】原锚点不变）
 * 形如：【玩家】荒逆（男，代词「他」）；无玩家名 ⇒ ''
 * 2026-12-25 雷定音配套（只补事实、零规则文案）：`player.title`（公开身份标签，如「散修」）存在时嵌入括号，
 * 形如 `【玩家】荒逆（男，散修，代词「他」）`；无 `title` 时与旧输出逐字一致。
 */
function buildPlayerAnchorLine(player) {
  const name = String(player?.name || player?.characterName || '').trim();
  if (!name) return '';
  const p = pronounFor(player?.gender);
  const g = genderShort(player?.gender);
  const t = String(player?.title || '').trim().slice(0, 30);
  if (p) return `【玩家】${name}（${g}，${t ? t + '，' : ''}代词「${p}」）`;
  if (t) return `【玩家】${name}（${t}）`;
  return `【玩家】${name}`;
}

/**
 * 旁白代词对照行（结构化窄映射，非「尽量/应当」软规则）
 * 形如：【代词对照】荒逆（玩家）＝他、叶孤寒＝他、银霜＝她（旁白优先用姓名；未列者用姓名指代）
 * 全部未知性别 ⇒ ''（不输出空壳对照行）
 */
function buildPronounMappingLine({ characters = [], player = null } = {}) {
  const entries = [];
  const seen = new Set();
  const pName = String(player?.name || player?.characterName || '').trim();
  const pPron = pronounFor(player?.gender);
  if (pName && pPron) {
    entries.push(`${pName}（玩家）＝${pPron}`);
    seen.add(pName);
  }
  for (const c of Array.isArray(characters) ? characters : []) {
    const name = String(c?.name || c?.characterName || '').trim();
    const pron = pronounFor(c?.gender);
    if (!name || !pron || seen.has(name)) continue;
    seen.add(name);
    entries.push(`${name}＝${pron}`);
  }
  if (!entries.length) return '';
  return `【代词对照】${entries.join('、')}（优先用姓名；未列者用姓名指代）`;
}

module.exports = {
  normalizeGender,
  genderShort,
  pronounFor,
  buildPlayerAnchorLine,
  buildPronounMappingLine
};
