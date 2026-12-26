/**
 * 脏集合路由映射（**唯一来源**）——"写操作 ⇒ 该集合需要准实时 JSON 备份"
 *
 * ── 为什么单独成文件（BATCH H · 雷 2026-09-17 定音）──────────────────────────
 *   原表内联在 server.js（原 :218-239·今 `resolveDirtyCollection`/`validateCollectionNames` 自检块），**两处病**（本批修）：
 *     ① **7 条集合名与真实集合不符**（雷溯源：「以前架构崩溃过一次，造成的**两套字符配不上**」）——
 *        映射写 `gallery` / `gallery_v2` / `worldbook_entries` / `user_characters` / `user_saves` /
 *        `user_settings` / `user_ai_configs`，而真实集合（启动索引日志逐模型为准）是
 *        `galleries` / `gallery-v2` / `worldbookentries` / `usercharacters` / `usersaves` /
 *        `usersettings` / `useraiconfigs` ⇒ 脏标记打在**不存在的集合**上 ⇒
 *        **这些路由的准实时备份恒不触发**（物证：`backend/data/` 下 5 个 0.10KB 的空幻影镜像）。
 *     ② **前缀顺序遮蔽**：匹配循环遇首个前缀即 `break`，而 `/api/gallery` 排在 `/api/gallery/v2` 之前、
 *        `/api/games` 排在 `/api/games/:gameId/chronicle` 之前 ⇒ **更具体的前缀永不可达**
 *        （v2 的写记到 v1 头上；chronicle 路由完全不标记）。
 *   ⇒ 本模块：**名字以真实集合为准** + **最长前缀优先匹配** + **提供开机自检**（响亮）。
 *
 * ── 口径 ────────────────────────────────────────────────────────────────────
 *   · 本表的值 = **mongo 集合名**（不是路由名、不是模型名）
 *   · 集合名的**权威** = mongoose 模型的 `Model.collection.name`（由 `validateCollectionNames` 自检）
 *   · 只处理**写方法**（POST/PUT/PATCH/DELETE）——由调用方 `server.js` 把关
 *
 * @module config/collection-route-map
 */

'use strict';

/** 路由前缀 → **真实 mongo 集合名** */
const COLLECTION_ROUTE_MAP = {
  '/api/characters': 'characters',
  '/api/user-characters': 'usercharacters',
  '/api/games/:gameId/chronicle': 'chronicle-v2',   // ★更具体者在前（与下方排序双保险）
  '/api/games': 'games',
  '/api/dialogue': 'dialogues',
  '/api/dialogues': 'dialogues',
  // SETTINGS-P2-2026-0722: memories/experiences 全链已拆除
  '/api/settings': 'settings',
  '/api/worldbook': 'worldbookentries',
  '/api/gallery/v2': 'gallery-v2',                  // ★更具体者在前
  '/api/gallery': 'galleries',
  '/api/user/settings': 'usersettings',
  '/api/user/saves': 'usersaves',
  '/api/user/ai-config': 'useraiconfigs',
  '/api/scenes': 'scenes',
  '/api/objects': 'objects',
  '/api/characterSchedules': 'characterschedules',
  // TD-20261224-TERMINAL-REALM-PROD：单路由映射只标主写集合；
  // 各集合的额外 service 写口由 terminalRealmProductionService / discoveryService 逐一 markDirty。
  '/api/terminal-realms/observe': 'terminal_realm_discoveries',
  '/api/terminal-realms/explore': 'terminal_realm_discoveries',
  '/api/terminal-realms/hint': 'terminal_realm_discoveries',
  '/api/terminal-realms/blueprint/activate': 'terminal_realm_quotas',
  '/api/terminal-realms/blueprint': 'terminal_blueprints',
  '/api/terminal-realms/enter': 'terminal_realms',
  '/api/terminal-realms/read': 'terminal_realms',
  '/api/terminal-realms/continue': 'terminal_realms',
  '/api/terminal-realms/seal': 'terminal_realms',
  '/api/terminal-realms/leave': 'terminal_realms',
  '/api/terminal-realms/state': 'terminal_realms',
  // TD-FACTION-P0-2（2026-08-19）：势力系统路由——首领变更走 ensureSingleLeader 单一入口
  '/api/factions': 'factions'
};

/**
 * ★**最长前缀优先**的匹配表（BATCH H 病②之修）
 * 不用依赖"作者恰好把具体项写在前面"这种隐含顺序（判例④-26 同族：锚/逻辑不得依赖隐含时序）。
 */
const DIRTY_ROUTES_BY_SPECIFICITY = Object.entries(COLLECTION_ROUTE_MAP)
  .slice()
  .sort((a, b) => b[0].length - a[0].length);

/**
 * 把映射键编译成**锚定的匹配式**（BATCH H 病③之修）
 *
 * ★为什么不能直接用 `startsWith`：键里含 **Express 路径参数**（`/api/games/:gameId/chronicle`），
 *   而 URL 里是实参（`/api/games/g1/chronicle`）⇒ `startsWith` **永远匹配不到** ⇒ 该条映射
 *   从写下那天起就是**死映射**（旧代码同病，已实测 `'/api/games/g1/chronicle'` 落到 `'games'`）。
 *   ⇒ 编译为正则：字面部分转义、`:param` ⇒ `[^/]+`、整体 `^` 锚定。
 *
 * @param {string} key - 形如 `/api/games/:gameId/chronicle`
 * @returns {RegExp}
 */
function compileKey(key) {
  const escaped = String(key)
    .split('/')
    .map(seg => (seg.startsWith(':')
      ? '[^/]+'
      : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/');
  return new RegExp(`^${escaped}`);
}

/** 预编译（每键一次） */
const COMPILED_DIRTY_ROUTES = DIRTY_ROUTES_BY_SPECIFICITY.map(([key, collection]) => ({
  key,
  collection,
  re: compileKey(key)
}));

/**
 * 解析某 URL 应标记哪个集合（最长前缀优先 · 支持 `:param` 段）
 * @param {string} url - 通常传 `req.originalUrl`
 * @returns {string|null} 集合名；无匹配 ⇒ null
 */
function resolveDirtyCollection(url) {
  const u = String(url || '');
  if (!u) return null;
  for (const { re, collection } of COMPILED_DIRTY_ROUTES) {
    if (re.test(u)) return collection;
  }
  return null;
}

/**
 * 取当前已注册模型的**真实集合名**集合（无需数据库连接）
 * @param {Object} models - `require('mongoose')`（或 models 索引）用于枚举；缺省用全局 mongoose
 * @returns {Set<string>}
 */
function realCollectionNames(mongooseLib = null) {
  const m = mongooseLib || require('mongoose');
  const names = new Set();
  for (const n of m.modelNames()) {
    try { names.add(m.model(n).collection.name); } catch (_) { /* 忽略异常模型 */ }
  }
  return names;
}

/**
 * 开机自检：映射里的每个集合名是否都对应一个**真实集合**（响亮，判例③-2）
 *
 * ★**必须先注册模型**（`require('../models')`）才有 `modelNames()`；否则会**误报全部不存在**。
 *   若调用时一个模型都没注册 ⇒ 返回 `skipped:true`（**不误报**，由调用方记一行"跳过"）。
 *
 * @returns {{ok: boolean, skipped: boolean, total: number, unknown: string[]}}
 */
function validateCollectionNames(mongooseLib = null) {
  const real = realCollectionNames(mongooseLib);
  const total = Object.keys(COLLECTION_ROUTE_MAP).length;
  if (real.size === 0) return { ok: true, skipped: true, total, unknown: [] };
  const unknown = [...new Set(Object.values(COLLECTION_ROUTE_MAP))].filter(c => !real.has(c));
  return { ok: unknown.length === 0, skipped: false, total, unknown };
}

module.exports = {
  COLLECTION_ROUTE_MAP,
  DIRTY_ROUTES_BY_SPECIFICITY,
  compileKey,
  resolveDirtyCollection,
  realCollectionNames,
  validateCollectionNames
};
