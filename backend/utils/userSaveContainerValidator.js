/**
 * UserSave 后天容器校验与补全工具
 *
 * 施工令：TD-2026-0717-WDG-PHASE1 批次 E
 * 依据：66-05 UserSave 后天数据治理 §3.1（dingyined 2026-07-17）
 *
 * 职责：
 *   1. validate*：按 Schema Registry（registry-usersave.json）分级校验容器实例
 *   2. reconcile*：补全容器缺失字段默认值（只补缺失，不覆盖已有值）
 *
 * 边界（Phase 1）：
 *   - 纯函数，不操作数据库；持久化由 SaveStateService 负责
 *   - 不替换 UserSave.data.* 的 Mixed 类型（Phase 4 范围）
 */

const registry = require('../schemas');

// ═══════════════════════════════════════════════════════════
//  容器默认值（与 66-05 §3.1 子 Schema 草案一致）
// ═══════════════════════════════════════════════════════════

const CONTAINER_DEFAULTS = {
  characterStates: () => ({
    acquiredHexagram: { name: '', symbol: '', changedAt: null, triggerBeadId: '' },
    currentLocation: '',
    presenceScene: '',
    presenceAt: null,
    favorability: 50,
    trust: 50,
    mood: '平静',
    yaoHistory: [],
    relationshipFlags: {},  // GW-014 方案 D：开放词表对象 {flagName: count}
    relationshipModifiers: []
    // TD-YAOCHAIN-P2 刻意缺席：houtian 不入 defaults——旧档「无 houtian」是设计语义
    // （消费侧段省略依赖缺失判定），reconcile 若默认注入空壳会污染全量旧档。
    // houtian 的补偿通道 = saveStateService.rebuildHoutian（从 yaoHistory 实值条目重放，
    // 仅对有真变爻记录的档补建），见 saveStateService.reconcileContainers 挂载点。
  }),

  objectInstances: () => ({
    sixStates: { current: 1, history: [] },
    currentSceneId: '',
    currentLocation: '',
    ownership: { ownerType: 'unowned', ownerId: '', acquiredAt: null },
    ownershipHistory: [],
    reflectionHistory: [],
    reflectionCount: 0,
    lastReflectedAt: null
  }),

  acquiredObservation: () => ({
    dimensions: {
      interventionDepth: { value: 0.5, bias: '', swingCount: 0 },
      emotionalExpression: { value: 0.5, bias: '', swingCount: 0 },
      timeOrientation: { value: 0.5, bias: '', swingCount: 0 },
      spaceOrientation: { value: 0.5, bias: '', swingCount: 0 }
    },
    dominantHexagram: '',
    trajectory: []
  })
};

// ═══════════════════════════════════════════════════════════
//  校验（委托 Schema Registry）
// ═══════════════════════════════════════════════════════════

/**
 * 校验角色后天状态
 * @param {object} state - save.data.characterStates[characterId]
 * @returns {{ errors: string[], warns: string[] }}
 */
function validateCharacterState(state) {
  return registry.validateContainer('characterStates', state || {});
}

/**
 * 校验应物后天实例
 * @param {object} instance - save.data.objectInstances[objectId]
 * @returns {{ errors: string[], warns: string[] }}
 */
function validateObjectInstance(instance) {
  return registry.validateContainer('objectInstances', instance || {});
}

/**
 * 校验玩家角色后天观察
 * @param {object} observation - save.data.userCharacter.acquiredObservation
 * @returns {{ errors: string[], warns: string[] }}
 */
function validateAcquiredObservation(observation) {
  return registry.validateContainer('acquiredObservation', observation || {});
}

// ═══════════════════════════════════════════════════════════
//  补全（reconcile）：只补缺失，不覆盖已有值
// ═══════════════════════════════════════════════════════════

function _isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
}

function _deepClone(v) {
  if (v === undefined) return undefined;
  return JSON.parse(JSON.stringify(v));
}

/**
 * 递归补全：defaults 中的每个键，current 缺失时填入默认值
 * @param {object} defaults
 * @param {object} current
 * @param {string} prefix - 当前路径前缀（用于 added 报告）
 * @param {string[]} added - 已补字段路径收集
 * @returns {object} 补全后的新对象
 */
function _reconcile(defaults, current, prefix, added) {
  if (!_isPlainObject(current)) {
    if (current === undefined || current === null) {
      if (prefix) added.push(prefix);
      return _deepClone(defaults);
    }
    return current;
  }

  const out = { ...current };
  for (const [key, defVal] of Object.entries(defaults)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (out[key] === undefined) {
      out[key] = _deepClone(defVal);
      added.push(path);
    } else if (_isPlainObject(defVal) && !Array.isArray(defVal) && defVal !== null) {
      out[key] = _reconcile(defVal, out[key], path, added);
    }
  }
  return out;
}

function _makeReconciler(containerName) {
  return function reconcile(current) {
    const added = [];
    const value = _reconcile(CONTAINER_DEFAULTS[containerName](), current || {}, '', added);
    return { value, added };
  };
}

/**
 * 补全角色后天状态缺失字段
 * @returns {{ value: object, added: string[] }}
 */
const reconcileCharacterState = _makeReconciler('characterStates');

/**
 * 补全应物后天实例缺失字段
 * @returns {{ value: object, added: string[] }}
 */
const reconcileObjectInstance = _makeReconciler('objectInstances');

/**
 * 补全玩家角色后天观察缺失字段
 * @returns {{ value: object, added: string[] }}
 */
const reconcileAcquiredObservation = _makeReconciler('acquiredObservation');

module.exports = {
  CONTAINER_DEFAULTS,
  validateCharacterState,
  validateObjectInstance,
  validateAcquiredObservation,
  reconcileCharacterState,
  reconcileObjectInstance,
  reconcileAcquiredObservation
};