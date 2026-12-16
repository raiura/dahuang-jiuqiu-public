/**
 * Jest 配置（TD-TERRITORY-WA 施工顺手治理·2026-08-27）
 *
 * 项目测试双轨约定：
 *   - `tests/*.test.js` = jest 套件（真库真路由断言，npx jest 直跑）
 *   - `tests/*.spec.js` = 独立自检脚本（自带 runner，node 直跑；如 b3-world-consolidation / scene-fission-service，
 *     文件头注释均标明「运行：cd backend && node tests/...」）
 *
 * 历史债：无配置时 jest 默认 testMatch 把 *.spec.js 一并捕入——standalone 脚本零 jest 用例报
 * 「Your test suite must contain at least one test」，且其 process.exit 会杀死整个 jest 进程
 * （症状：全量回归出不了摘要、日志只剩单个套件的残骸）。
 * 故 testMatch 收敛为 *.test.js；spec.js 回归一律 node 直跑（TERRITORY-WA 施工令实录有案）。
 */
module.exports = {
  testMatch: ['<rootDir>/tests/**/*.test.js'],
  testEnvironment: 'node',
  // 测试库守卫（2026-09-10 测试治理）：包裹 mongoose.connect，连生产库 `galgame` 即抛错。
  // 缘起：tests/ 下曾有套件硬编码连真库并真写（schedule-integration.test.js 建/删 5 集合），
  //       跑一次 npx jest 就污染生产库、中断还留脏数据（E11000 根因）。
  // 见 tests/helpers/testDb.js。
  setupFiles: ['<rootDir>/tests/helpers/jestDbGuard.js', '<rootDir>/tests/helpers/jestScopeSwitch.js'],
};
