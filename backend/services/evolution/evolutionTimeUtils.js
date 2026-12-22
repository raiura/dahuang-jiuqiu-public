/**
 * EvolutionTimeUtils — 游戏时间/推演工具函数
 *
 * 职责：存放与业务规则无关的游戏时间计算工具，避免 EvolutionEngine 与
 *       EvolutionContextBuilder / 规则插件之间产生循环依赖。
 */

// ★2026-12-20（长距 move 修复·6.6）：12/30/12 只读 TIME_HIERARCHY 权威，
// 不在演化工具里另写一份常数（皇极历无闰、无大小月；改常数会与 TimeEngine 漂移）。
const { TIME_HIERARCHY } = require('../../config/time-hierarchy');

class EvolutionTimeUtils {
  /**
   * 计算两个游戏时间之间相隔的天数
   * @param {Object} fromTime - { year, month, day, hour }
   * @param {Object} toTime - { year, month, day, hour }
   * @returns {Number}
   */
  static _calculateGameDays(fromTime, toTime) {
    const HOURS_PER_DAY = TIME_HIERARCHY.HOUR_PER_DAY;
    const DAYS_PER_MONTH = TIME_HIERARCHY.DAY_PER_MONTH;
    const MONTHS_PER_YEAR = TIME_HIERARCHY.MONTH_PER_YEAR;

    const fromTotal = fromTime.year * MONTHS_PER_YEAR * DAYS_PER_MONTH * HOURS_PER_DAY +
                      fromTime.month * DAYS_PER_MONTH * HOURS_PER_DAY +
                      fromTime.day * HOURS_PER_DAY +
                      fromTime.hour;

    const toTotal = toTime.year * MONTHS_PER_YEAR * DAYS_PER_MONTH * HOURS_PER_DAY +
                    toTime.month * DAYS_PER_MONTH * HOURS_PER_DAY +
                    toTime.day * HOURS_PER_DAY +
                    toTime.hour;

    return Math.floor((toTotal - fromTotal) / HOURS_PER_DAY);
  }

  /**
   * 从游戏时间推进 N 时辰
   * @param {Object} time - { year, month, day, hour }
   * @param {Number} hours
   * @returns {Object}
   */
  static _addGameHours(time, hours) {
    const HOURS_PER_DAY = TIME_HIERARCHY.HOUR_PER_DAY;
    const DAYS_PER_MONTH = TIME_HIERARCHY.DAY_PER_MONTH;
    const MONTHS_PER_YEAR = TIME_HIERARCHY.MONTH_PER_YEAR;

    let { year, month, day, hour } = time;
    hour += hours;

    while (hour >= HOURS_PER_DAY) {
      hour -= HOURS_PER_DAY;
      day++;
    }
    while (day > DAYS_PER_MONTH) {
      day -= DAYS_PER_MONTH;
      month++;
    }
    while (month > MONTHS_PER_YEAR) {
      month -= MONTHS_PER_YEAR;
      year++;
    }

    return { year, month, day, hour };
  }

  /**
   * 从游戏时间推进 N 天（支持负数，用于推演日回退）
   * @param {Object} time - { year, month, day, hour }
   * @param {Number} days
   * @returns {Object}
   */
  static _addGameDays(time, days) {
    const DAYS_PER_MONTH = TIME_HIERARCHY.DAY_PER_MONTH;
    const MONTHS_PER_YEAR = TIME_HIERARCHY.MONTH_PER_YEAR;

    let { year, month, day, hour } = time;
    day += days;

    while (day > DAYS_PER_MONTH) {
      day -= DAYS_PER_MONTH;
      month++;
    }
    while (month > MONTHS_PER_YEAR) {
      month -= MONTHS_PER_YEAR;
      year++;
    }
    while (day < 1) {
      day += DAYS_PER_MONTH;
      month--;
    }
    while (month < 1) {
      month += MONTHS_PER_YEAR;
      year--;
    }

    return { year, month, day, hour };
  }

  /**
   * 按推演日对世界事件分组
   * @param {Array} worldEvents
   * @param {Number} actualDays
   * @param {Object} toTime
   * @returns {Array<Array>}
   */
  static _groupWorldEventsByDay(worldEvents, actualDays, toTime) {
    const groups = Array.from({ length: actualDays }, () => []);
    if (!worldEvents || !worldEvents.length) return groups;

    for (const event of worldEvents) {
      const st = event?.spacetime;
      if (!st) continue;

      for (let day = 0; day < actualDays; day++) {
        const gt = this._addGameDays(toTime, -(actualDays - day - 1));
        if (st.year === gt.year && st.month === gt.month && st.day === gt.day) {
          groups[day].push(event);
          break;
        }
      }
    }

    return groups;
  }
}

module.exports = EvolutionTimeUtils;
