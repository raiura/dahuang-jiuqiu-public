/**
 * calendarDisplay — 历法显示服务（2026-09-02·雷定音历法模型）
 *
 * 模型（雷定音原话存照）：「先做一套大荒历（底层真轴·珠子唯一坐标）……轩辕历是世俗的历法，
 * 之前可能还有天帝历、劫元历——这些不过是凡俗对大荒历其中一段时间点的叫法」。
 * → 一套大荒历走到底；年号=大荒历真轴上的区间名（calendarConfig.rangeStart 标起点）。
 *
 * 坐标溶剂铁律：珠子的 spacetime 有两种写法（平铺年 {1.1.1.1+year} / 分解坐标 fromTotalYears 产出），
 * 一切换算走 toTotalYears 总年数（两写法殊途同归），禁直读 year 字段当绝对年。
 * 精度口径（雷定音）：标签到日，不到时辰。
 *
 * 三标：dahuangLabel（大荒历绝对年）+ eraLabel（年号区间：轩辕历N年/前N年/无）+ relativeLabel（相对故事开场）。
 * hjgLabel：皇极经世高位位置（第X元第X会第X运第X世——fromTotalYears 分解）。
 */
const { toTotalYears, fromTotalYears } = require('../config/time-hierarchy');

const _cache = new Map(); // gameId → { storyStartTotal, storyStartYear, eras: [{name, startTotal, startYear}] }
const _CACHE_TTL = 5 * 60 * 1000;

async function _load(gameId) {
  const hit = _cache.get(gameId);
  if (hit && Date.now() - hit.ts < _CACHE_TTL) return hit.data;
  const models = require('../models');
  const calendars = await models.CalendarConfig.find({ gameId }).lean();
  // 主干历=无 rangeStart 者（大荒历）；年号区间=有 rangeStart 者（轩辕历/天帝历/劫元历……）
  const mainNoRange = calendars.find(c => !c.rangeStart?.year) || null;
  const main = mainNoRange || calendars[0] || null;
  const storyStartYear = main?.startTime?.year || 1;
  const storyStartTotal = toTotalYears({ origin: 1, epoch: 1, cycle: 1, era: 1, year: storyStartYear, month: main?.startTime?.month || 1, day: main?.startTime?.day || 1, hour: 0 });
  // ★TD-20261222-ROSTER-LEADER-TIME：主干历起点是模板正源（书级、跨档共享）的**唯一时钟锚**。
  //   名册联动不得再查不存在的 UserSave('__template__')；这里把同一 main 的 startTime 一并返回，
  //   供名册写口通过本模块单口取时（避免在 rosterFacts 里再造一份“哪份是主干历”的判据）。
  // ★只有“确为无 rangeStart 的主干历”才对外给 startTime；若只有年号区间从历，
  //   main 仍可为显示回退取 calendars[0]，但名册取时不得把从历起点（如轩辕历 15 年）当书钟。
  const startTime = mainNoRange?.startTime ? {
    year: Number(mainNoRange.startTime.year),
    month: Number(mainNoRange.startTime.month ?? 1),
    day: Number(mainNoRange.startTime.day ?? 1),
    hour: Number(mainNoRange.startTime.hour ?? 0)
  } : null;
  const eras = calendars.filter(c => c.rangeStart?.year).map(c => ({
    name: (c.calendarName || '').replace(/^大荒/, ''),   // 「大荒轩辕历」→「轩辕历」
    startYear: c.rangeStart.year,
    startTotal: toTotalYears({ origin: 1, epoch: 1, cycle: 1, era: 1, year: c.rangeStart.year, month: 1, day: 1, hour: 0 })
  })).sort((a, b) => a.startTotal - b.startTotal);
  const data = { storyStartTotal, storyStartYear, startTime, eras };
  _cache.set(gameId, { ts: Date.now(), data });
  return data;
}

/**
 * 珠/时刻的三标计算（纯计算+缓存配置·非纯函数因读配置）
 * @param {Object} spacetime - 珠 spacetime（任意写法·走 toTotalYears 溶剂）
 * @param {Object} cal - _load 产物
 */
function computeLabels(spacetime, cal) {
  const total = toTotalYears(spacetime || {});
  const flatYear = Math.floor(total) + 1;               // 大荒历真轴年（当前年第 N 年=完成 N-1+1）
  const month = spacetime?.month ?? 1;
  const day = spacetime?.day ?? 1;
  const dahuangLabel = `大荒历${flatYear}年${month}月${day}日`;

  // 皇极经世高位位置（fromTotalYears 分解·序数渲染）
  const h = fromTotalYears(total);
  const hjgLabel = `第${h.origin}元·第${h.epoch}会·第${h.cycle}运·第${h.era}世·第${h.year}年`;

  // 年号区间：命中最后一个起点 ≤ 当前的年号
  let eraLabel = '';
  const era = cal.eras.filter(e => e.startTotal <= total).pop();
  if (era) {
    eraLabel = `${era.name}${Math.floor(total - era.startTotal) + 1}年`;
  } else if (cal.eras.length) {
    const first = cal.eras[0];
    eraLabel = `${first.name}前${Math.floor(first.startTotal - total) + 1}年`;
  }

  // 相对故事开场（双标之另一翼）
  const diff = Math.floor(total - cal.storyStartTotal);
  const relativeLabel = diff === 0 ? '故事开场当年'
    : diff > 0 ? `故事开场后${diff}年`
    : `故事开场前${-diff}年`;

  return { dahuangLabel, eraLabel, relativeLabel, hjgLabel };
}

/** 入口：gameId+spacetime → 三标（任一珠/钻取段通用） */
async function toDisplayLabels(gameId, spacetime) {
  const cal = await _load(gameId);
  return computeLabels(spacetime, cal);
}

module.exports = { toDisplayLabels, computeLabels, _load };
