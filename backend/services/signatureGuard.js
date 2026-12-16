/**
 * SignatureGuard - 象数签名守卫
 * 
 * 为每个世界实体（角色、场景、应物）计算一个本地哈希签名，
 * 代表其当前"象数状态"。下次凝练前比对签名，若未变则跳过。
 * 
 * Phase A 核心模块 · 经济地基
 * 
 * @module services/signatureGuard
 */

const crypto = require('crypto');
const Logger = require('../utils/logger');

/**
 * 签名版本号
 * 字段结构变化时升级，强制重新计算
 */
const SIGNATURE_VERSION = 1;

/**
 * 实体类型签名配置
 * 字段路径基于实际模型侦察结果（2026-06-09）
 */
const SIGNATURE_CONFIG = {
  character: {
    version: SIGNATURE_VERSION,
    fields: [
      { key: 'runtimeState.currentLocation', label: '位置' },      // 原设计: currentSceneId
      { key: 'relationship.favor', label: '好感' },                // 原设计: emotionalState
      { key: 'relationship.trust', label: '信任' },
      { key: 'relationship.mood', label: '情绪' },
      { key: 'mingPan.daXian.0.step', label: '大限步数' },         // mingPan.daXian[0].step
      { key: 'congenital.hexagram.name', label: '先天卦象' },       // 原设计: hexagram
      { key: 'congenital.sixYao', label: '六爻' }                  // 原设计: sixViews
    ]
  },
  scene: {
    version: SIGNATURE_VERSION,
    fields: [
      { key: 'hexagram.name', label: '卦象' },
      { key: 'sixViews', label: '六观' },
      { key: 'historicalAura.description', label: '气场' },
      { key: 'defaultCharacters', label: '在场角色' }
    ]
  },
  object: {
    version: SIGNATURE_VERSION,
    fields: [
      { key: 'currentSceneId', label: '位置' },
      { key: 'sixStates.current', label: '六态' },
      { key: 'initialOwnerType', label: '归属类型' },             // 原设计: ownership.ownerType
      { key: 'initialOwnerId', label: '归属ID' },                 // 原设计: ownership.ownerId
      { key: 'isVisible', label: '显隐' }
    ]
  }
};

class SignatureGuard {
  /**
   * 计算实体签名
   * @param {String} entityType - 'character' | 'scene' | 'object'
   * @param {Object} entity - 当前实体数据（从数据库读取的plain object）
   * @returns {Object} { hash, fields, version }
   */
  static compute(entityType, entity) {
    const config = SIGNATURE_CONFIG[entityType];
    if (!config) {
      throw new Error(`[SignatureGuard] 未知实体类型: ${entityType}`);
    }

    const fieldValues = {};
    const fieldSnapshots = [];

    for (const field of config.fields) {
      const value = this._getFieldValue(entity, field.key);
      fieldValues[field.key] = value;
      
      // 为调试和diff提供结构化快照
      fieldSnapshots.push({
        key: field.key,
        label: field.label,
        value: this._serializeForHash(value),
        hash: this._hashValue(value)
      });
    }

    // 二次哈希：先各字段MD5，再拼接后整体MD5
    const combined = fieldSnapshots.map(f => f.hash).join('|');
    const hash = crypto.createHash('md5').update(combined).digest('hex');

    return {
      type: entityType,
      version: config.version,
      hash,
      fields: fieldSnapshots,
      computedAt: new Date().toISOString()
    };
  }

  /**
   * 检查是否需要凝练
   * @param {String} entityType - 'character' | 'scene' | 'object'
   * @param {String} entityId - 实体ID
   * @param {Object} currentEntity - 当前实体数据
   * @param {Object} signatureCache - 缓存对象 { [entityId]: { hash, updatedAt } }
   * @returns {Object} { needsCondense, reason, oldHash, newHash, diffFields }
   */
  static check(entityType, entityId, currentEntity, signatureCache) {
    try {
      const newSig = this.compute(entityType, currentEntity);
      const cacheKey = `${entityType}_${entityId}`;
      const oldSig = signatureCache?.[cacheKey];

      // 首次凝练：无历史签名
      if (!oldSig) {
        return {
          needsCondense: true,
          reason: '首次签名，无历史记录',
          oldHash: null,
          newHash: newSig.hash,
          diffFields: [],
          signature: newSig
        };
      }

      // 版本升级：强制重新计算
      if (oldSig.version !== newSig.version) {
        const diff = this.diffFields(oldSig.fields, newSig.fields);
        return {
          needsCondense: true,
          reason: `签名版本升级: ${oldSig.version} → ${newSig.version}`,
          oldHash: oldSig.hash,
          newHash: newSig.hash,
          diffFields: diff,
          signature: newSig
        };
      }

      // 签名比对
      if (oldSig.hash === newSig.hash) {
        return {
          needsCondense: false,
          reason: '签名未变',
          oldHash: oldSig.hash,
          newHash: newSig.hash,
          diffFields: [],
          signature: newSig
        };
      }

      // 签名变化：分析哪些字段变了
      const diff = this.diffFields(oldSig.fields, newSig.fields);
      return {
        needsCondense: true,
        reason: `字段变化: ${diff.map(d => d.label).join(', ')}`,
        oldHash: oldSig.hash,
        newHash: newSig.hash,
        diffFields: diff,
        signature: newSig
      };

    } catch (err) {
      // 降级策略：签名计算出错 → 视为"签名变化"，强制凝练
      const errDetail = err?.stack || err?.message || JSON.stringify(err) || '未知错误';
      Logger.error(`[SignatureGuard] 签名计算失败 ${entityType}/${entityId}: ${errDetail}`);
      return {
        needsCondense: true,
        reason: `签名计算异常: ${err?.message || JSON.stringify(err) || '未知错误'}`,
        oldHash: null,
        newHash: null,
        diffFields: [],
        signature: null,
        error: err.message
      };
    }
  }

  /**
   * 比对两个签名的字段差异
   * @param {Array} oldFields - 旧签名字段快照
   * @param {Array} newFields - 新签名字段快照
   * @returns {Array} 变化字段列表 [{ key, label, oldValue, newValue }]
   */
  static diffFields(oldFields, newFields) {
    const diff = [];
    const oldMap = new Map((oldFields || []).map(f => [f.key, f]));
    const newMap = new Map((newFields || []).map(f => [f.key, f]));

    for (const [key, newField] of newMap) {
      const oldField = oldMap.get(key);
      if (!oldField) {
        diff.push({ key, label: newField.label, oldValue: null, newValue: newField.value });
      } else if (oldField.hash !== newField.hash) {
        diff.push({ key, label: newField.label, oldValue: oldField.value, newValue: newField.value });
      }
    }

    // 检测被删除的字段
    for (const [key, oldField] of oldMap) {
      if (!newMap.has(key)) {
        diff.push({ key, label: oldField.label, oldValue: oldField.value, newValue: null });
      }
    }

    return diff;
  }

  /**
   * 从对象中按点路径取值
   * @param {Object} obj 
   * @param {String} path - 点路径，如 'runtimeState.currentLocation'
   * @returns {any}
   */
  static _getFieldValue(obj, path) {
    if (!obj || typeof obj !== 'object') return undefined;
    
    const parts = path.split('.');
    let current = obj;
    
    for (const part of parts) {
      if (current === null || current === undefined) return undefined;
      
      // 数组索引支持：mingPan.daXian.0.step
      if (/^\d+$/.test(part)) {
        current = current[parseInt(part)];
      } else {
        current = current[part];
      }
    }
    
    return current;
  }

  /**
   * 将值序列化为可哈希字符串
   * @param {any} value 
   * @returns {String}
   */
  static _serializeForHash(value) {
    if (value === undefined) return '__undefined__';
    if (value === null) return '__null__';
    if (typeof value === 'object') {
      // 数组：排序后序列化（针对defaultCharacters等）
      if (Array.isArray(value)) {
        return JSON.stringify(value.slice().sort());
      }
      // 对象：按键排序后序列化
      const sorted = {};
      const keys = Object.keys(value).sort();
      for (const k of keys) {
        sorted[k] = value[k];
      }
      return JSON.stringify(sorted);
    }
    return String(value);
  }

  /**
   * 计算单个值的MD5哈希
   * @param {any} value 
   * @returns {String}
   */
  static _hashValue(value) {
    const serialized = this._serializeForHash(value);
    return crypto.createHash('md5').update(serialized).digest('hex');
  }

  /**
   * 获取签名配置（用于调试和观测台展示）
   * @param {String} entityType 
   * @returns {Object}
   */
  static getConfig(entityType) {
    return SIGNATURE_CONFIG[entityType] || null;
  }

  /**
   * 获取所有支持的实体类型
   * @returns {Array<String>}
   */
  static getSupportedTypes() {
    return Object.keys(SIGNATURE_CONFIG);
  }
}

module.exports = SignatureGuard;
