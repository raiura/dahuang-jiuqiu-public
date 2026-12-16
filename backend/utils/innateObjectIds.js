/**
 * 体质格引用键归一（TD-20261111-CHARACTERCARD-D7a · Y-6 S-3）
 *
 * `characterStates[cid].innateObjectIds` 的**唯一归一入口**：
 *   · 必须是字符串数组（非数组 / 非字符串项 ⇒ 抛 TypeError，不静默跳过）；
 *   · trim；空串 ⇒ 抛错（防"写了个空引用"）；
 *   · 去重保序；
 *   · 上限 32（防御性·体质清单不应无限长）。
 * 空数组合法（= 解绑）——由写口把键删掉，不落 `[]`。
 */

const MAX_INNATE_OBJECT_IDS = 32;

function normalizeInnateObjectIds(input) {  if (!Array.isArray(input)) {
    throw new TypeError('innateObjectIds 必须是字符串数组');
  }
  const out = [];
  for (const raw of input) {
    if (typeof raw !== 'string') {
      throw new TypeError('innateObjectIds 必须为字符串数组（含非字符串项）');
    }
    const id = raw.trim();
    if (!id) throw new TypeError('innateObjectIds 含空字符串');
    if (!out.includes(id)) out.push(id);
  }
  if (out.length > MAX_INNATE_OBJECT_IDS) {
    throw new RangeError(`innateObjectIds 超过上限 ${MAX_INNATE_OBJECT_IDS}`);
  }
  return out;
}

/**
 * #36 收口（2026-11-12）：`setCharacterState` 是泛型键级 merge（无白名单/归一/objects 校验），
 * 若 callers 传入 `innateObjectIds` 即可绕过唯一写口 `setInnateObjectIds`。
 * 本函数把该**受保护键**从泛型 updates 中剥掉（其余键原样、不改入参）；
 * 语义 = 泛型写口对该键**只读**：已有值经 merge 保留，新值只能走专用写口。
 */
function stripProtectedCharacterStateUpdates(updates) {
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
    return { updates, stripped: false };
  }
  if (!Object.prototype.hasOwnProperty.call(updates, 'innateObjectIds')) {
    return { updates, stripped: false };
  }
  const copy = { ...updates };
  delete copy.innateObjectIds;
  return { updates: copy, stripped: true };
}

module.exports = {
  MAX_INNATE_OBJECT_IDS,
  normalizeInnateObjectIds,
  stripProtectedCharacterStateUpdates
};
