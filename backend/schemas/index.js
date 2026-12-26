/**
 * Schema Registry Loader —— 世界数据治理层 Phase 1
 *
 * 依据：docs/会典/66-世界数据治理层/06-Schema Registry规范.md（dingyined 2026-07-17）
 * 施工令：docs/运志/TD-2026-0717-WDG-PHASE1_世界数据治理层Phase1施工令.md 批次 A
 *
 * 职责：
 *   1. 加载 backend/schemas/registry-*.json（按实体缓存）
 *   2. 提供字段元数据查询（getFieldMeta）
 *   3. 提供数据完整性校验（validateEntity / validateContainer），
 *      按 Registry 的 required + degradation 分级输出 { errors, warns }
 *
 * 边界（Phase 1）：
 *   - 纯函数，无副作用；不读数据库、不抛异常
 *   - 消费端（CharacterService / dialoguePromptBuilder 等）自行决定如何记录日志
 *   - usersave 实体使用 validateContainer 校验单个容器实例
 */

const fs = require('fs');
const path = require('path');

const ENTITY_FILES = {
  character: 'registry-character.json',
  scene: 'registry-scene.json',
  object: 'registry-object.json',
  worldstate: 'registry-worldstate.json',
  usersave: 'registry-usersave.json',
  // TD-P3P0（2026-08-10 雷定音）：chronicle 此前缺失——机制断裂（契约 R2），
  // registry-diff 对珠子完全失效。补齐后 loadRegistry('chronicle') 可加载、diff 可校验。
  chronicle: 'registry-chronicle.json',
  // HJVP2（2026-08-28 雷定音 决策点④案A）：世界志（game 级轻量记档）——registry 补登同批件（71 清单 §7.3）
  worldlog: 'registry-worldlog.json',
  // TD-20260929-GAMES P2（负责人 2026-09-29 定音「可以按你的推荐来」⇒ 走乙案）：
  //   `games` 是 WORLD_COLLECTIONS 里第 1 个「既有 A 类世界定义、又有 B 类运行时状态」的集合，
  //   此前**三处都没有** authority 声明（本表 / registry-diff ENTITIES / import-world-data 的
  //   COLLECTION_TO_ENTITY）⇒ 一次例行 `--force` 导入把整份模板文档 `$set` 盖到真库。
  //   ⇒ 补 `game` 实体：A 类（title/description/worldSetting/config.*/chatUIConfig.* …）模板权威，
  //     B 类（stats.plays/stats.likes/version/worldVersion/creator/parentGame …）永不覆盖。
  game: 'registry-game.json',
  // TD-20260929-WBENTRY P2（负责人 2026-09-29 批「按你的推荐来」⇒ 乙案）：
  //   `worldbookentries` 是 WATCH §四.2 点名的**第 2 个无保护同型集合**，且是**最硬的一个**
  //   —— 今日干跑 6/6 档全中（`usageCount` 2/15/23/26/26/1 ⇢ 模板 0/2/3/8/3/0 全部回退，
  //   另 `lastTriggered`/`updatedAt` 的 BSON `Date` 会被写成 `null`/字符串）。
  //   它此前三处都没有 authority 声明（本表 / registry-diff ENTITIES / COLLECTION_TO_ENTITY）
  //   ⇒ 一次例行 `--force` 就把整份模板文档 `$set` 盖到真库。
  //   ⇒ 补 `worldbookentries` 实体：A 类（`name`/`keys`/`content`/`priority`/`entryType`/
  //     `matchType`/`caseSensitive`/`insertPosition`/`depth`/`group`/`comment`/`enabled` …）
  //     模板权威；B 类（`usageCount`/`lastTriggered`/`gameId`/`createdAt`/`updatedAt`）永不覆盖。
  //   ★实体名用**集合名本身**（`worldbookentries`）而非单数：`import-world-data.js` 的
  //     `COLLECTION_TO_ENTITY` 是「复数集合名 → 单数实体」的映射约定（`characters→character`），
  //     但 `worldbookentries` 的**自然单数读法不唯一**（worldbookentry / worldbookEntry），
  //     且模板文件名、真库集合名、导出/备份/路由映射三处一律是 `worldbookentries`
  //     （`routes/worldbook.js` 挂 `/api/worldbook` 但 `config/collection-route-map.js:37`
  //     映射到 `worldbookentries`）⇒ 取**与集合同名**，避免新造第二个名字（⑥-8）。
  worldbookentries: 'registry-worldbookentries.json',
  // ★TD-20261106-ACTION-DOMAIN-P0 P0-2（令 §一 · 影子期纯新增）：行动实体字段级 authority。
  //   ★**不进** COLLECTION_TO_ENTITY —— `actions` 是**运行时集合、无模板权威**（仓根 `data/world/`
  //     无模板文件、`import-world-data.js` 不列入 WORLD_COLLECTIONS），加一条无消费者的映射会
  //     凭空改变「受 registry 保护」名单语义；理由逐字写在 registry-action.json 的 `_meta.purpose`。
  action: 'registry-action.json',
  // TD-20261224-TERMINAL-REALM-PROD：运行时档内记录，全部 authority=runtime；
  // 故意不进 COLLECTION_TO_ENTITY，禁止世界模板导入覆盖。
  terminalBlueprint: 'registry-terminal-blueprint.json',
  terminalRealm: 'registry-terminal-realm.json',
  terminalRealmQuota: 'registry-terminal-realm-quota.json',
  terminalRealmDiscovery: 'registry-terminal-realm-discovery.json'
};

/**
 * ★★唯一权威表：**mongo 集合名 → registry 实体名**（TD-20260930-SILENT2 件一 · 收敛点）
 *
 * ── 为什么它在这里（而不是让每个消费方各自持有一份）──────────────────────────────
 *   本表回答的是「**哪个 registry 实体治理这个集合**」⇒ 属于 **registry 层的知识**，
 *   与上面的 `ENTITY_FILES`（实体 → registry 文件）**必须同生共死**：
 *   `tests/cleanguard-clean-protected.test.js:180`（A2）已要求「映射到的实体都**真在 `ENTITY_FILES` 在册**」
 *   ⇒ 收进同一文件后，这条不变量由"靠锚去追两份抄本"升级为**结构性的**。
 *   ★两处消费方**本就各自 `require('../schemas')`**（`scripts/import-world-data.js:11` ·
 *     `services/backupService.js`）⇒ 本表放这里**不新增任何一条依赖边**；
 *     反之若让服务面去 require 脚本（`INV-20260929-DRIFTMAP §四 甲`的另一小案），
 *     会新造本仓第一例 `services → scripts` 依赖（依赖倒置）。
 *
 * ── 来历（每一行为什么在册）──────────────────────────────────────────────────────
 *   · `characters`/`scenes`/`objects` —— 世界定义三集合（2026-07-17 世界数据治理层 Phase 1 起）
 *   · `games` ← **TD-20260929-GAMES P2**（负责人 2026-09-29 定音「可以按你的推荐来」⇒ 乙案）
 *   · `worldbookentries` ← **TD-20260929-WBENTRY P2**（同批·同定音）
 *   两者的 `handleDoc` A/B 分流语义与逐字动机，见 `scripts/import-world-data.js` 本表上方注释。
 *
 * ── 纪律（判例 ④-41「同一病灶的第二个出口须同批收口」）────────────────────────────
 *   ★**任何消费方不许再抄一份手写名单**，一律 `COLLECTION_TO_ENTITY` / `Object.keys(...)` 派生
 *     （既有范式：`scripts/import-world-data.js:207 const REGISTRY_PROTECTED_COLLECTIONS = Object.keys(COLLECTION_TO_ENTITY);`）。
 *   ★**漂移审计面（`services/backupService.js`）也从这一张表派生** ——
 *     改前它自持 `{characters,scenes,objects}` 三条，对 `games`/`worldbookentries` **静默早退**
 *     （`INV-20260929-DRIFTMAP`：**闸配了、表没配**）。
 */
const COLLECTION_TO_ENTITY = {
  characters: 'character',
  scenes: 'scene',
  objects: 'object',
  games: 'game',                        // ★GAMES-P2：字段级 authority（registry-game.json）
  worldbookentries: 'worldbookentries', // ★WBENTRY-P2：实体名取集合名本身（⑥-8 不新造第二个名字）
};

const _cache = {};

/**
 * 加载指定实体的 Registry（带缓存）
 * @param {string} entity - character | scene | object | worldstate | usersave
 * @returns {object} Registry JSON 对象
 */
function loadRegistry(entity) {
  if (_cache[entity]) return _cache[entity];
  const file = ENTITY_FILES[entity];
  if (!file) {
    throw new Error(`[SchemaRegistry] 未知实体: ${entity}（可选：${Object.keys(ENTITY_FILES).join(', ')}）`);
  }
  const filePath = path.join(__dirname, file);
  const registry = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  _cache[entity] = registry;
  return registry;
}

/**
 * 清除缓存（测试 / 热更新用）
 */
function clearCache() {
  for (const key of Object.keys(_cache)) delete _cache[key];
}

/**
 * 展开 Registry 的字段映射。
 * fields 型实体直接返回 fields；usersave 返回 null（请用 getContainerFields）。
 * @param {string} entity
 * @returns {object|null}
 */
function getFieldsMap(entity) {
  const registry = loadRegistry(entity);
  return registry.fields || null;
}

/**
 * 获取 usersave 容器字段映射
 * @param {string} containerName - characterStates | objectInstances | acquiredObservation
 * @returns {object}
 */
function getContainerFields(containerName) {
  const registry = loadRegistry('usersave');
  const container = registry.containers && registry.containers[containerName];
  if (!container) {
    throw new Error(`[SchemaRegistry] 未知容器: ${containerName}（可选：${Object.keys(registry.containers || {}).join(', ')}）`);
  }
  return container.fields || {};
}

/**
 * 将 usersave Registry 的 containers 摊平为 diff 可用的点路径字段映射。
 * - keyed 容器（characterStates/objectInstances）→ data.<container>.*.<field>
 * - mounted 容器（acquiredObservation）→ 使用 container.mountedAt 作为前缀
 * - data 级非容器字段 → 直接按 registry.fields 中的点路径登记
 */
function getUserSaveFieldsMap() {
  const registry = loadRegistry('usersave');
  const fields = {};
  const containers = registry.containers || {};
  for (const [containerName, container] of Object.entries(containers)) {
    const base = container.mountedAt || `data.${containerName}`;
    const containerFields = container.fields || {};
    const isKeyed = !!container.keyedBy;
    const prefix = isKeyed ? `${base}.*.` : `${base}.`;
    for (const [fieldName, meta] of Object.entries(containerFields)) {
      fields[`${prefix}${fieldName}`] = meta;
    }
  }
  const dataFields = registry.fields || {};
  for (const [fieldName, meta] of Object.entries(dataFields)) {
    fields[fieldName] = meta;
  }
  return fields;
}

/**
 * 查询单个字段的元数据
 * @param {string} entity
 * @param {string} fieldPath - 点路径，如 'congenital.hexagram.name'
 * @returns {object|undefined}
 */
function getFieldMeta(entity, fieldPath) {
  const fields = getFieldsMap(entity);
  return fields ? fields[fieldPath] : undefined;
}

/**
 * 按点路径读取嵌套值。支持 'a.b.c'。
 * @param {object} obj
 * @param {string} fieldPath
 * @returns {*}
 */
function getByPath(obj, fieldPath) {
  if (!obj || !fieldPath) return undefined;
  const parts = fieldPath.split('.');
  let cur = obj;
  for (const part of parts) {
    if (cur === undefined || cur === null) return undefined;
    cur = cur[part];
  }
  return cur;
}

/**
 * 判定字段值是否视为"缺失"
 * @param {*} value
 * @param {object} meta
 * @returns {boolean}
 */
function isMissing(value, meta) {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string' && value.trim() === '') return true;
  if (Array.isArray(value)) {
    if (value.length === 0) return true;
    if (meta.minItems && value.length < meta.minItems) return true;
  }
  return false;
}

/**
 * 将 Mongoose Document 等输入规范化为 plain object
 * @param {*} data
 * @returns {object}
 */
function normalizeData(data) {
  if (data && typeof data.toObject === 'function') return data.toObject();
  return data || {};
}

/**
 * 校验一组字段映射，返回分级结果
 * @param {object} fieldsMap
 * @param {object} data
 * @returns {{ errors: string[], warns: string[] }}
 */
function validateFields(fieldsMap, data) {
  const errors = [];
  const warns = [];
  const doc = normalizeData(data);

  for (const [fieldPath, meta] of Object.entries(fieldsMap)) {
    // deprecated 字段允许缺失，不校验
    if (meta.deprecated) continue;
    // map 值路径（如 visual.emotionCGs.*）不做通用校验
    if (fieldPath.endsWith('.*')) continue;

    // 数组成员路径（如 congenital.sixYao[].position）
    if (fieldPath.includes('[]')) {
      const [prefix, ...rest] = fieldPath.split('[].');
      const suffix = rest.join('[].');
      const arr = getByPath(doc, prefix);
      // 数组本身缺失由父字段（如 congenital.sixYao）负责报告
      if (!Array.isArray(arr) || arr.length === 0) continue;
      arr.forEach((item, idx) => {
        const value = suffix ? getByPath(item, suffix) : item;
        collect(fieldPath.replace('[]', `[${idx}]`), value, meta, errors, warns);
      });
      continue;
    }

    const value = getByPath(doc, fieldPath);
    collect(fieldPath, value, meta, errors, warns);
  }

  return { errors, warns };
}

function collect(fieldPath, value, meta, errors, warns) {
  if (!isMissing(value, meta)) return;
  const label = meta.description ? `${fieldPath}（${meta.description}）` : fieldPath;
  if (meta.degradation === 'ERROR') {
    errors.push(label);
  } else if (meta.degradation === 'WARN') {
    warns.push(label);
  }
  // INFO / SILENT 缺失不报告
}

/**
 * 校验实体数据（character / scene / object / worldstate）
 * @param {string} entity
 * @param {object} data - plain object / lean object / Mongoose Document
 * @returns {{ errors: string[], warns: string[] }}
 */
function validateEntity(entity, data) {
  const fields = getFieldsMap(entity);
  if (!fields) {
    throw new Error(`[SchemaRegistry] 实体 ${entity} 无 fields 结构（usersave 请用 validateContainer）`);
  }
  return validateFields(fields, data);
}

/**
 * 校验 usersave 后天容器实例
 * @param {string} containerName - characterStates | objectInstances | acquiredObservation
 * @param {object} data - 单个容器实例（如 save.data.objectInstances[objectId]）
 * @returns {{ errors: string[], warns: string[] }}
 */
function validateContainer(containerName, data) {
  const fields = getContainerFields(containerName);
  return validateFields(fields, data);
}

module.exports = {
  ENTITY_FILES,
  // ★★TD-20260930-SILENT2 件一：**唯一权威表**（集合名 → registry 实体）——消费方一律从这里派生
  COLLECTION_TO_ENTITY,
  loadRegistry,
  clearCache,
  getFieldsMap,
  getContainerFields,
  getUserSaveFieldsMap,
  getFieldMeta,
  getByPath,
  isMissing,
  validateEntity,
  validateContainer
};
