'use strict';

/**
 * TD-20260930-T3A · 「孤儿珠入口」守卫（关入口用·★不新造范式）
 * ═══════════════════════════════════════════════════════════════════════════════
 * **它是什么**：给"测试/种子/探针脚本"用的一道**入口闸**——让下面两件事都必须**显式声明**：
 *   **(1)** 目标库是**生产库 `galgame`**（须 `--allow-db`）；
 *   **(2)** 要写的 `saveId` **不在 `usersaves` 里**（＝写下去的每一颗都是**孤儿珠**，须 `--allow-orphan-write`）。
 *
 * **它不是删除者**：本件**一行数据都不动**（无任何写方法·无任何查询方法），只做"允不允许跑"的判定。
 *
 * ── 范式来源（★照抄成法·不另造）─────────────────────────────────────────────
 *   · **① 双闸**（意图 ∧ 权限分开）        ← `INV-20260929-DGWRITE §三` · 现役样本
 *                                            `cleanup-orphan-chronicle-beads.js:138 evaluateGates()`
 *   · **⑤ 环境分离**（`--db=<名>` 真改 URI）← 同件 `:123 resolveDbName()` / `:131 resolveUri()`
 *   · **④ 禁猜/期望值**（不確定 ⇒ 停手只报）← 同件 `checkExpectation()`
 *   · **④-40**（只读脚本禁 `require('./models')`）⇒ **本件不 require 任何模型**（纯函数·零 autoIndex）
 *
 * ── 为什么本批要它（T3A 只读普查的读数·2026-09-30）──────────────────────────
 *   `usersaves` **19 档** · `chronicle-v2` **88,295** 颗 ⇒ 其中 **180** 颗属 **32 个
 *   不在 `usersaves` 里的档**（判据 B `{ saveId: { $nin: <19 档> ∪ {'__template__'} } }`）。
 *   这 180 颗的**入口之一**就是"脚本拿着一个**固定/派生 `saveId`** 直接写库"：
 *   `test-clean-save-celestial.js:37` `test_celestial_<ms>`（**永不注册**·→ `TimeEngine.advance` → `chronicle-v2`）
 *   · `seed-world-beads.js:10` `mem_1780324361459_3932` · `seed-character-chronicle.js:13` /
 *   `seed-scene-consolidation.js:11` `mem_1781138279562_2352` · `setup-main-window-test-state.js:12` /
 *   `probe-movement-double-click.js:15` `fixture_save_observatory_001`。
 *
 * ── 承重行（判例 ⑤-19）─────────────────────────────────────────────────────
 *   · **"不再默认写生产"** = `evaluateEnvGate()` 里 `if (isProd && !allowDb)` **这一行**；
 *   · **"不再默认写孤儿档"** = `evaluateSaveGate()` 里 `if (isProd && !allowOrphan)` **这一行**；
 *   · **"`--db=<名>` 真改目标 URI"** = `resolveUri()` 里 `if (!flagOf(argv, '--db')) return baseUri;` **这一行**。
 *
 * ── 边界（★不夸大）────────────────────────────────────────────────────────
 *   · 本闸**只管本进程直连的那个库**：若脚本另经 **HTTP**（如 `probe-movement-double-click.js` 打
 *     `PROBE_BASE`）让**另一个后端**去写库，那个后端的库**本闸看不到**（须由该后端自身配置把关）。
 *   · 本闸**不保证**"跑下去不产生孤儿珠"——它只保证**生产库 + 未注册档**这两个条件**必须被点名**。
 *     测试库（`galgame_test`）下写未注册档 ⇒ **只声明·不停手**（正常测试路径逐字不变）。
 * ═══════════════════════════════════════════════════════════════════════════════
 */

/** 生产库名（★唯一权威来源与 `tests/helpers/testDb.js:32 PROD_DB_NAME` 同名同义） */
const PROD_DB = 'galgame';

const has = (argv, f) => Array.isArray(argv) && argv.includes(f);
const flagOf = (argv, f) => {
  const p = f + '=';
  const hit = (Array.isArray(argv) ? argv : []).find((a) => a.startsWith(p));
  return hit ? hit.slice(p.length) : null;
};

/** ⑤ 环境分离：`--db=<名>` 优先，其次 URI 路径，缺省 = 生产库名（★承重：缺省不静默变测试库） */
function resolveDbName(argv, uri) {
  const explicit = flagOf(argv, '--db');
  if (explicit) return String(explicit);
  const m = String(uri || '').split('?')[0].match(/^mongodb(?:\+srv)?:\/\/[^/]*\/([^/]*)$/);
  return m && m[1] ? decodeURIComponent(m[1]) : PROD_DB;
}

/** ⑤ 环境分离的**承重行**：`--db=<名>` 必须真的改**目标 URI**（不是只改打印） */
function resolveUri(argv, baseUri, dbName) {
  if (!flagOf(argv, '--db')) return baseUri;
  const m = String(baseUri || '').split('?')[0].match(/^(mongodb(?:\+srv)?:\/\/[^/]*\/)[^/]*$/);
  return m ? m[1] + dbName : baseUri;
}

/**
 * 闸①（环境·意图）：目标库 = **生产库** ⇒ 须 `--allow-db`。
 * ★承重行 = `if (isProd && !allowDb)`。摘掉它 ⇒ 生产库默认放行（必红）。
 */
function evaluateEnvGate(argv, uri) {
  const dbName = resolveDbName(argv, uri);
  const isProd = dbName === PROD_DB;
  const allowDb = has(argv, '--allow-db');
  if (isProd && !allowDb) {
    return {
      ok: false, code: 4, dbName, isProd, allowDb,
      reason:
        `[拒绝] 目标库是**生产库** \`${PROD_DB}\`（dbName=${dbName}）⇒ 须显式 \`--allow-db\`（双闸：` +
        '本脚本作者不连真库，执行权只在主会话）。若要写测试库 ⇒ 加 `--db=galgame_test`。'
    };
  }
  return { ok: true, code: 0, dbName, isProd, allowDb, reason: null };
}

/**
 * 闸②（档位·禁猜）：`saveId` **不在 `usersaves`** ⇒ 写下去的每一颗都是**孤儿珠**。
 * · 生产库 + 未注册档 ⇒ **停手·零写**（须 `--allow-orphan-write` 才放行）；★承重行 = `if (isProd && !allowOrphan)`。
 * · 测试库 + 未注册档 ⇒ **只声明**（正常测试路径逐字不变）。
 * · 档位存在 ⇒ 不拦（正例）。
 * @param {{saveExists: boolean, isProd: boolean, argv: string[], saveId?: string}} p
 */
function evaluateSaveGate({ saveExists, isProd, argv, saveId } = {}) {
  const allowOrphan = has(argv, '--allow-orphan-write');
  if (saveExists !== false) {
    return { ok: true, code: 0, orphanRisk: false, allowOrphan, reason: null };
  }
  if (isProd && !allowOrphan) {
    return {
      ok: false, code: 5, orphanRisk: true, allowOrphan,
      reason:
        `[拒绝] 档位守卫：saveId=${saveId || '(未给)'} **不在 usersaves 里** ⇒ 本脚本写下的每一颗珠` +
        '都将是**孤儿珠**（`saveId $nin` 判据）。生产库下须显式 `--allow-orphan-write` 才放行；' +
        '或改 `--db=galgame_test`（测试库下不停手·只声明）。'
    };
  }
  return {
    ok: true, code: 0, orphanRisk: true, allowOrphan,
    reason: `[声明] saveId=${saveId || '(未给)'} 不在 usersaves 里 ⇒ 本次写入**全部是孤儿珠**（测试库·不停手）`
  };
}

/**
 * 组合闸（脚本唯一的出口判定）：先环境、后档位。
 * @param {{argv: string[], uri: string, saveExists?: boolean, saveId?: string}} p
 */
function evaluateOrphanDoorGate({ argv, uri, saveExists, saveId } = {}) {
  const env = evaluateEnvGate(argv, uri);
  if (!env.ok) return { ...env, orphanRisk: null, envOnly: true };
  const save = evaluateSaveGate({ saveExists, isProd: env.isProd, argv, saveId });
  return {
    ok: save.ok,
    code: save.ok ? 0 : save.code,
    dbName: env.dbName,
    isProd: env.isProd,
    allowDb: env.allowDb,
    orphanRisk: save.orphanRisk,
    allowOrphan: save.allowOrphan,
    reason: save.reason,
    envOnly: false
  };
}

module.exports = {
  PROD_DB,
  has,
  flagOf,
  resolveDbName,
  resolveUri,
  evaluateEnvGate,
  evaluateSaveGate,
  evaluateOrphanDoorGate
};
