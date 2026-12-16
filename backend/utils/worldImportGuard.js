/**
 * worldImportGuard.js — 世界数据导入的「只插不改（INSERT_ONLY）」判定
 *
 * 诞生缘由（TD-20260929-CALGUARD · P2）：
 *   `scripts/import-world-data.js` 的 `WORLD_COLLECTIONS` **含 `calendarconfigs`**，但它**不在**
 *   `COLLECTION_TO_ENTITY` 里 ⇒ 落到「无 registry 集合 ⇒ 维持全量 `$set`」分支；
 *   而世界模板 `data/world/calendarconfigs.json` 里那份的 `_id`（`cal_1777507689911_3988`）
 *   与**真库完全相同** ⇒ **一次世界导入就会把真库历法起点从 `1270000` 覆盖成模板的 `3421`**。
 *
 * ★为什么严重（施工判据·逐字引 `backend/routes/qianlong.js:1342-1343`）：
 *   「种子规模由历法 `startTime` 配置决定：**生产配置 1270000 岁** ⇒ **168 颗**；
 *     测试 fixture `startTime=3421` ⇒ **40 颗**——**勿把测试口径当生产预期（本轮实测反转教训）**」
 *   ⇒ 覆盖它**不只是改标签**：世界框架珠的 `cur`（`qianlongService.js:1636-1642`）是**全局序数**，
 *     直接由 `startTime` 推出 ⇒ **种子规模会从 168 颗打到 40 颗**（世界框架骨架上界与 `cap` 不变，
 *     但 `cur` 的元/会/运/世/年位整体塌回小值 ⇒ 生成器产出的层级窗口全部改变）。
 *
 * ★★TD-20260929-CALGUARD-S（P2 · 2026-09-29）—— 同一病灶的**第二个出口**（判例 ④-41）：
 *   P3 复验发现 `settings` 与 `calendarconfigs` **完全同型**（模板 `_id` 与真库逐一相同 +
 *   不在 `COLLECTION_TO_ENTITY` ⇒ 走「无 registry ⇒ 全量 `$set`」）。今日真库读数（只读探针）：
 *     模板 `apiKey = ""` ⇢ 库内 `sk-4d71…b137`（★**此处即已脱敏**）· 模板 `model = deepseek-chat`
 *     ⇢ 库内 `deepseek-flash` ⇒ **一次常规 `--force` 世界导入就把生产 AI 密钥抹成空串**
 *     （4+ 服务以 `!settings.apiKey` 作 AI 配置闸门 ⇒ **数据丢失 + 功能中断**）。
 *   ⇒ 本批把 `settings` 纳入 `INSERT_ONLY_COLLECTIONS`，三条语义与历法**逐字同款**
 *     （缺档照旧插入 / 已存在永不 `$set` / 不一致 ⇒ 响亮 ERROR + 跳过）。
 *   ★**比对字段集按集合分派**（`INSERT_ONLY_DECISION_FIELDS`）：`calendarconfigs` 仍用**显式 6 键**
 *     （逐字未动）；**未声明**的集合用「模板 ∪ 库内 顶层键 − 书签键」兜底 ⇒ **新字段不会漏报**
 *     （历法那批的教训：漏一个字段 = 静默判"一致"）。
 *   ★**差异值渲染必须脱敏**（`SENSITIVE_FIELD_RE` / `renderDiffValue`）：字段名命中
 *     `apiKey`/`secret`/`token`/`password` 一类时只打印 `sk-4d71…b137` 形态 —— ERROR 文案会进
 *     终端与日志文件，**明文生产密钥不许落进去**（判例 ③-7：不许超发）。
 *
 * ★为什么本模块**必须**存在（而不是把判定写在 `import-world-data.js` 里）：
 *   判定是**写侧 authority 分级**的单一权威 —— 脚本侧只许"接线"到它，不许另写一份判据。
 *   ★**P3 阻断 B-1 整改后，脚本已可被安全引入**（判据已不成立·故此处同步改述，遵 ③-7）：
 *     `import-world-data.js` 现已 ① 加 `if (require.main === module)` 守卫
 *     ② `module.exports` 出**可注入依赖的** `handleDoc(name, doc, ctx)` / `cleanCollection(...)`
 *     ③ `require('../models')` 与 `mongoose.connect` **都已收进 `main()`**（判例 ④-40）。
 *     ⇒ 锚现在**驱动脚本导出的那条真实代码路径**（桩 collection 记录 `$set`/`deleteMany`），
 *       不再只对纯函数返回值做断言 —— 这正是"守卫被摘掉也全绿"那个洞的补法。
 *   ★本模块仍是**纯函数**（零 `require('./models')`、零 DB、零副作用），脚本 require 它；
 *     jest 既 require **本文件**（判定语义），也 require **脚本**（接线与写口）。
 *     —— 这是"可单测的判定 + 脚本侧接线"的**两条腿**，缺一条就会出现上一版那种假绿。
 *
 * 判据（三条语义，负责人 2026-09-29 定音）：
 *   1. 库内**不存在**该 `_id` ⇒ **照旧插入**（新环境开档需要历法）；
 *   2. 库内**已存在** ⇒ **永不 `$set` 覆写**：
 *        · 定音字段**一致** ⇒ 报告"一致/跳过"，不写；
 *        · 定音字段**不一致** ⇒ **响亮报告（ERROR 级文案 + 打印两侧差异）并跳过该文档**；
 *      **绝不静默改**（守住本仓"不许静默改数据"的红线）。
 *   3. 导出侧对称：`export-world-data.js` 的 `WORLD_COLLECTIONS` **一个字都不许动**（它仍含
 *      `calendarconfigs`）。两侧名单**有意不一致**——**导出侧是读（对称性要求它列全）**，
 *      **导入侧是写（须按 authority 分级）**。详见 `import-world-data.js` 的常量注释。
 *
 * 纪律：本文件是**纯函数**，不得引入 DB / 模型 / 日志依赖（判例 ④-40 精神：
 *       观测面与判定面都不许带写副作用）。
 */

'use strict';

/**
 * 只插不改的集合名单（★导入侧专属；导出侧**故意**不含此概念）。
 *
 * ★名单键必须与脚本 `WORLD_COLLECTIONS` / 真库集合名**逐字一致**（大小写·单复数）——
 *   CALGUARD-S 实读三条核对：①脚本 `WORLD_COLLECTIONS` 里是 `'settings'`（小写复数）
 *   ②模板文件名 `data/world/settings.json` 的 `"collection": "settings"`
 *   ③真库 `listCollections()` 里就是 `settings`（`Setting` 模型 ⇒ mongoose 复数化）
 *   ⇒ 三处同字，故此处写 `'settings'`。
 */
const INSERT_ONLY_COLLECTIONS = ['calendarconfigs', 'settings'];

/**
 * `calendarconfigs` 的**定音字段**（比对口径 = 这 5 个顶层字段的存在与值）。
 *
 * ★为什么是这 5 个：它们是"这一份日历到底是不是同一份日历"的承重面 ——
 *   `startTime`（世界历起点 ⇒ 决定 `cur` 全局序数 ⇒ 决定世界框架珠种子规模）
 *   `anchorTime`（皇极锚）· `rangeStart`（年号区间起点 ⇒ 也是 `calendarDisplay` 判"主干历"的判据）
 *   `calendarName`（历名）· `timeUnits`（单位面：一年几月/一月几日/一日几辰）
 *   · `timeMode`（**进位模式语义开关** · 模型 `calendarConfig.js` enum `flat|layered`）。
 * ★**不含** `updatedAt` / `createdAt` / `__v` / `description` —— 那些是**书签不是内容**，
 *   把它们算进差异会让每一次导出-导入都报"不一致"（判定力被噪声淹没）。
 *
 * ★`timeMode` 为什么必须入册（P3 反核 §2.5 判定"报告完整不够"）：
 *   真库两份**都没有**该键（`$exists` = 0/2），模型默认 `flat`。若不入册，则
 *   **模板将来一旦给它写上 `timeMode:'layered'`**，比对会因"该字段不参比"而
 *   `diffs.length === 0` ⇒ **静默判"定音字段一致 ⇒ 跳过"**（既不计数也不报 ERROR）。
 *   ★入册**不改变 fail-safe 方向**：`existing != null` 的两条返回路径
 *   （`CONSISTENT` / `CONFLICT`）**都是 `shouldImport:false`** ⇒ 漏字段至多"漏报"，
 *   绝不可能"漏写"；补上它只是把"静默判一致"这一处**收窄为零**。
 */
const CALENDAR_CONFIG_DECISION_FIELDS = [
  'startTime', 'anchorTime', 'rangeStart', 'calendarName', 'timeUnits', 'timeMode',
];

/**
 * ★每集合的**比对字段集**（CALGUARD-S）：显式声明者按声明比；**未声明**者按
 * 「模板 ∪ 库内 顶层键 − 书签键」兜底。
 *
 * ★为什么必须按集合分派（而不是把 `settings` 也塞进上面那 6 键）：
 *   上面 6 键是**历法**的承重面；`settings` 文档里这 6 键**两侧都没有** ⇒ 若沿用同一字段集，
 *   比对恒得 `diffs.length === 0` ⇒ **静默判"一致 ⇒ 跳过"**：虽然"不写"是安全的（fail-safe），
 *   但**"不一致 ⇒ 响亮报告"这条语义会整条失效** —— 密钥被模板空串盯上却一声不响。
 *   ⇒ 故字段集必须与集合同行。★`calendarconfigs` 的 6 键**逐字未动**（它的锚 A4/B7/C3 钉着它）。
 *
 * ★兜底为什么用"并集 − 书签键"（而不是只遍历模板的键）：
 *   ①**只遍历模板键**会漏掉"库内多出的键"（历法那批的 `rangeStart` 就是这一形态，
 *      靠它在字段集里才被抓到）⇒ 并集才能两侧都报；
 *   ②**书签键**（`_id`/`updatedAt`/`createdAt`/`__v`）记录"何时被谁改过"，**不是内容** ——
 *      把它们算进差异会让**每一次**导出-导入都报"不一致"，判定力被噪声淹没
 *      （与上面 6 键排除 `updatedAt` 的理由同源）。
 *   ★兜底方向仍是**fail-safe**：`existing != null` 的两条返回路径**都是 `shouldImport:false`**
 *     ⇒ 字段集取宽只会"多报"，绝不"多写"。
 */
const INSERT_ONLY_DECISION_FIELDS = {
  calendarconfigs: CALENDAR_CONFIG_DECISION_FIELDS,
};

/** 书签键（比对时一律剔除；见上方"兜底为什么用并集 − 书签键"） */
const INSERT_ONLY_BOOKKEEPING_FIELDS = ['_id', 'updatedAt', 'createdAt', '__v'];

/**
 * 取某集合本次比对的字段集。
 * @param {String} collectionName
 * @param {Object|null} templateDoc
 * @param {Object|null} existingDoc
 * @returns {String[]}
 */
function resolveDecisionFields(collectionName, templateDoc, existingDoc) {
  const declared = INSERT_ONLY_DECISION_FIELDS[collectionName];
  if (declared) return declared;
  const keys = new Set([
    ...Object.keys(templateDoc || {}),
    ...Object.keys(existingDoc || {}),
  ]);
  for (const k of INSERT_ONLY_BOOKKEEPING_FIELDS) keys.delete(k);
  return [...keys].sort();
}

/**
 * ★敏感字段名（差异值渲染时**必须脱敏**）。
 *   判据：ERROR 文案会进终端 + `backend/logs/*`，而 `settings.apiKey` 是**活的生产密钥**
 *   ⇒ 明文落进日志 = 超发（③-7）。★只按**字段名**判，不按值判（值判会漏）。
 */
const SENSITIVE_FIELD_RE = /(api[-_]?key|secret|token|password|passwd|credential)/i;

/**
 * 差异值渲染：常规字段走 `brief`；**敏感字段脱敏为 `sk-4d71…b137` 形态**。
 *
 * ★已脱敏的两种可读性保留：① 空串仍显示 `""`（"模板把密钥抹成空串"这件事必须看得出来）
 *   ② `collectLeafDiffs` 产出的 `<模板无此键>` / `<库内无此键>` 标记**原样透出**
 *      （存在性差异不是值，无需脱敏）。
 *   ★脱敏形态带引号只为与 `brief`（JSON）的其它差异行同形。
 *
 * @param {String} path - dot-path（末段即字段名）
 * @param {*} v - 值（已由 `collectLeafDiffs` 归一过 undefined ⇒ `<模板无此键>`）
 * @returns {String}
 */
function renderDiffValue(path, v) {
  if (!SENSITIVE_FIELD_RE.test(String(path))) return brief(v);
  if (typeof v === 'string') {
    if (v === '') return '""';
    // 存在性标记**原样透出**（"一方缺键"不是值，脱敏它反而藏起判据）
    if (v === '<模板无此键>' || v === '<库内无此键>') return v;
    // 带引号只为与 `brief`（JSON）的其它差异行**同形**，便于人读；不改变脱敏强度
    if (v.length > 11) return `"${v.slice(0, 7)}…${v.slice(-4)}"`;
    return `"***（已脱敏·${v.length} 字符）"`;
  }
  return '"***（已脱敏）"';
}

/** 判定原因码（**稳定枚举**：锚按它断言，改字面即红——不许只测文案） */
const CALENDAR_IMPORT_REASON = {
  /** 库内无此 `_id` ⇒ 插入（新环境开档） */
  DB_MISSING: 'DB_MISSING',
  /** 库内已有且定音字段逐值一致 ⇒ 跳过（不写） */
  CONSISTENT: 'CONSISTENT',
  /** 库内已有且定音字段有差异 ⇒ **响亮报告并跳过**（永不 `$set`） */
  CONFLICT: 'CONFLICT',
  /**
   * `--clean` 模式：调用方声明"库内已被清空" ⇒ 按"库内无此档"处理。
   * ★TD-20260929-CALGUARD（P3 阻断 B-2 整改）：**导入脚本已不再对 INSERT_ONLY 集合执行
   *   `deleteMany`**（`cleanCollection()` 会拦下并响亮报 ERROR）⇒ 这一态在脚本侧
   *   **已不可达**（库内该 `_id` 若存在，就必然是"真存在"）。保留它是为了：
   *   ① 判定函数语义自洽（"库内为空"这件事由调用方声明，不由函数猜）；
   *   ② 锚 B2 继续钉住"clean 不能把'有档'读成'无档'以外的任何扩张"。
   */
  CLEAN: 'CLEAN',
};

/** 打印用：JSON 串截断（脚本内已有同族 `brief`，此处保持零依赖自持） */
function brief(v, max = 120) {
  const s = JSON.stringify(v);
  if (s === undefined) return 'undefined';
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/**
 * 深度比对两份值，产出**叶子级**差异项（dot-path）。
 * 只走进"两侧都是普通对象"的分支；数组按整体比对（`units.months` 这种长数组不逐项展开）。
 *
 * @param {*} tmplVal - 模板侧值
 * @param {*} dbVal - 库内值
 * @param {String} path - 当前 dot-path
 * @param {Array} out - 收集器
 */
function collectLeafDiffs(tmplVal, dbVal, path, out) {
  const tmplIsObj = tmplVal !== null && typeof tmplVal === 'object' && !Array.isArray(tmplVal);
  const dbIsObj = dbVal !== null && typeof dbVal === 'object' && !Array.isArray(dbVal);

  if (tmplIsObj && dbIsObj) {
    const keys = new Set([...Object.keys(tmplVal), ...Object.keys(dbVal)]);
    for (const k of keys) {
      collectLeafDiffs(tmplVal[k], dbVal[k], `${path}.${k}`, out);
    }
    return;
  }

  if (JSON.stringify(tmplVal ?? null) === JSON.stringify(dbVal ?? null)) return;

  out.push({
    path,
    template: tmplVal === undefined ? '<模板无此键>' : tmplVal,
    existing: dbVal === undefined ? '<库内无此键>' : dbVal,
    // 存在性差异单列（"一方缺键"与"值不同"是两种病，报告里要能分开读）
    presenceMismatch:
      (tmplVal === undefined) !== (dbVal === undefined),
  });
}

/**
 * ★★判定核心：INSERT_ONLY 集合的该文档是否应当由模板写入。
 *
 * ★**名字里的 `CalendarConfig` 是历史名** —— CALGUARD 批只堵了历法；**CALGUARD-S 起本函数
 *   是名单内全部集合的判定**（`collection` 决定比对字段集，见 `resolveDecisionFields`）。
 *   保留旧名是为了**不制造第二份判据**：脚本与锚共用这一个函数（④-41 的教训 —— 同一病灶
 *   的第二出口若各写一份判据，两份必然漂移）。
 *
 * **纯函数**：不读库、不写库、不打日志；调用方（脚本）按返回值决定写与怎么报。
 *
 * @param {Object|null} templateDoc - 模板文档（`data/world/<集合>.json` 的一份）
 * @param {Object|null} existingDoc - 库内同 `_id` 文档；`null`/`undefined` = 库内不存在
 * @param {Object} [opts]
 * @param {Boolean} [opts.isClean=false] - `--clean` 模式（库内已清空 ⇒ 视同不存在）
 * @param {String} [opts.collection='calendarconfigs'] - 集合名（缺省 = 历史调用点口径）
 * @returns {{shouldImport: Boolean, reason: String, diffs: Array, message: String}}
 *   · `shouldImport` —— **true 只允许出现在两种情形**：库内不存在 / `--clean` 已清空；
 *   · `reason` —— 见 `CALENDAR_IMPORT_REASON`（枚举值与集合无关，故未改名）；
 *   · `diffs` —— 差异项数组（`{path, template, existing, presenceMismatch}`），一致/缺档时为空；
 *   · `message` —— 供调用方直接打印的**判据句**（ERROR 级文案的正文由调用方加前缀）。
 */
function shouldImportCalendarConfig(templateDoc, existingDoc, opts = {}) {
  const { isClean = false, collection = 'calendarconfigs' } = opts;
  const isCalendar = collection === 'calendarconfigs';
  /** 文案用：历法说"定音字段/历法配置"，其它集合说"比对字段/文档"（★③-7：不许名实不符） */
  const fieldWord = isCalendar ? '定音字段' : '比对字段';

  if (existingDoc === null || existingDoc === undefined) {
    return {
      shouldImport: true,
      reason: isClean ? CALENDAR_IMPORT_REASON.CLEAN : CALENDAR_IMPORT_REASON.DB_MISSING,
      diffs: [],
      message: isClean
        ? (isCalendar ? '库内已清空（--clean）⇒ 按新档插入历法配置'
                      : `库内已清空（--clean）⇒ 按新档插入 ${collection} 文档`)
        : (isCalendar ? '库内无此 _id ⇒ 照旧插入（新环境开档需要历法）'
                      : `库内无此 _id ⇒ 照旧插入（新环境开档需要 ${collection} 文档）`),
    };
  }

  const fields = resolveDecisionFields(collection, templateDoc, existingDoc);
  const diffs = [];
  for (const field of fields) {
    collectLeafDiffs(templateDoc?.[field], existingDoc?.[field], field, diffs);
  }

  if (diffs.length === 0) {
    return {
      shouldImport: false,
      reason: CALENDAR_IMPORT_REASON.CONSISTENT,
      diffs: [],
      message: `${fieldWord}一致（${fields.join('/')}）⇒ 跳过，不写`,
    };
  }

  const why = isCalendar
    ? '★这不是"模板权威冲突里那种可以加参数放行的冲突"：历法起点是数据裁定，不许由导入脚本放行，须走人工定音。'
    : `★这不是"模板权威冲突里那种可以加参数放行的冲突"：${collection} 存的是**运行态权威数据**` +
      '（AI 密钥 / 模型名 等），不许由导入脚本放行，须走人工定音。';
  return {
    shouldImport: false,
    reason: CALENDAR_IMPORT_REASON.CONFLICT,
    diffs,
    message:
      `${fieldWord}不一致（${diffs.length} 处）⇒ **拒绝覆写**（INSERT_ONLY：永不 $set 已有` +
      `${isCalendar ? '历法配置' : ` ${collection} 文档`}）。` + why,
  };
}

/**
 * 把 `shouldImportCalendarConfig` 的判定渲染成**可直接 console.error 的多行文本**。
 * 抽成函数只为让"ERROR 级文案 + 两侧差异"这句判据**有承重行**（判例 ⑤-19）。
 *
 * ★CALGUARD-S：文案**按集合分派** —— 历法仍逐字是「历法守卫 / 历法配置 / 改真库历法」
 *   （既有 `--dry-run` 基线逐字不变），其它集合用「只插不改守卫 / 文档 / 改真库 <集合> 数据」
 *   （③-7：把一个 `settings` 文档叫"历法配置"就是名实不符）。
 * ★差异值一律经 `renderDiffValue`：**敏感字段脱敏**（明文密钥不许落进终端与日志）。
 *
 * @param {String} collectionName
 * @param {Object} decision - `shouldImportCalendarConfig` 的返回值
 * @param {Object} templateDoc
 * @returns {String} 多行文本（调用方加 `[WorldImport]` 前缀）
 */
function renderCalendarConflictReport(collectionName, decision, templateDoc) {
  const isCalendar = collectionName === 'calendarconfigs';
  const lines = [];
  const id = templateDoc?._id ?? '(未知 _id)';
  lines.push(
    `✋ [${isCalendar ? '历法守卫' : '只插不改守卫'} · ERROR] ${collectionName}/${id}：${decision.message}`
  );
  if (decision.reason === CALENDAR_IMPORT_REASON.CONFLICT) {
    lines.push(`   模板与真库两侧差异（逐字段·模板 ⇢ 库内=现值，**库内为准**）：`);
    for (const d of decision.diffs) {
      lines.push(`     ${d.path}: 模板=${renderDiffValue(d.path, d.template)} ⇢ 库内=${renderDiffValue(d.path, d.existing)}`);
    }
    lines.push(
      `   处置：**跳过该文档**（不改库）。` +
      (isCalendar
        ? '若要改真库历法，请走负责人定音后的显式写操作。'
        : `若要改真库 ${collectionName} 数据，请走负责人定音后的显式写操作。`)
    );
  }
  return lines.join('\n');
}

module.exports = {
  INSERT_ONLY_COLLECTIONS,
  CALENDAR_CONFIG_DECISION_FIELDS,
  INSERT_ONLY_DECISION_FIELDS,
  INSERT_ONLY_BOOKKEEPING_FIELDS,
  CALENDAR_IMPORT_REASON,
  shouldImportCalendarConfig,
  renderCalendarConflictReport,
  // 供锚单独取用（叶子级差异器 / 字段集解析 / 脱敏渲染）
  collectLeafDiffs,
  resolveDecisionFields,
  renderDiffValue,
};
