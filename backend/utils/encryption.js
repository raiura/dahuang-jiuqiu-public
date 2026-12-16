/**
 * AI 密钥加密工具
 * 
 * 用途：对存储在数据库中的 API 密钥进行对称加密。
 * 算法：AES-256-GCM
 * 密钥来源：环境变量 AI_KEY_ENCRYPTION_SECRET
 * 
 * 格式：iv:authTag:ciphertext（十六进制，以冒号分隔）
 * 
 * 兼容策略：
 * - 如果字段不是加密格式（即旧明文数据），decrypt 会原样返回，便于平滑迁移。
 * - 如果未设置 AI_KEY_ENCRYPTION_SECRET：
 *   - 生产环境抛出错误，强制配置。
 *   - 开发环境使用 fallback 密钥并打印警告，避免阻塞本地开发。
 */

const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;        // 128-bit IV
const AUTH_TAG_LENGTH = 16;  // 128-bit auth tag
const KEY_LENGTH = 32;       // 256-bit key

/**
 * 获取加密密钥。
 * 从环境变量派生固定长度的 256-bit 密钥。
 */
function getKey() {
  const secret = process.env.AI_KEY_ENCRYPTION_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        '[Encryption] AI_KEY_ENCRYPTION_SECRET is required in production. ' +
        'Please set a strong random secret in your environment.'
      );
    }
    // 2026-08-25 雷指令：警告只打一次（无 secret 环境不再每次 AI 调用刷 2 行）
    if (!global.__encryptionFallbackWarned) {
      global.__encryptionFallbackWarned = true;
      console.warn(
        '[Encryption] AI_KEY_ENCRYPTION_SECRET is not set. ' +
        'Using fallback key for development only. ' +
        'DO NOT use fallback in production.'
      );
    }
    // Fallback key for local development; never use in production.
    return crypto.createHash('sha256').update('dhjqbase-dev-fallback-key').digest();
  }
  return crypto.createHash('sha256').update(secret).digest();
}

/**
 * 判断一段文本是否已经是加密格式。
 * 加密格式：hex(16 bytes IV) : hex(16 bytes authTag) : hex(ciphertext)
 */
function isEncrypted(text) {
  if (!text || typeof text !== 'string') return false;
  const parts = text.split(':');
  if (parts.length !== 3) return false;
  const [ivHex, authTagHex] = parts;
  return (
    ivHex.length === IV_LENGTH * 2 &&
    authTagHex.length === AUTH_TAG_LENGTH * 2
  );
}

/**
 * 加密明文文本。
 * @param {string} plainText 
 * @returns {string} 加密后的字符串，格式 iv:authTag:ciphertext
 */
function encrypt(plainText) {
  if (plainText === null || plainText === undefined || plainText === '') {
    return plainText;
  }
  const key = getKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  let encrypted = cipher.update(String(plainText), 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`;
}

/**
 * 解密加密文本。
 * 如果输入不是加密格式（例如旧明文），则原样返回。
 * @param {string} encryptedText 
 * @returns {string}
 */
function decrypt(encryptedText) {
  if (encryptedText === null || encryptedText === undefined || encryptedText === '') {
    return encryptedText;
  }
  const text = String(encryptedText);
  if (!isEncrypted(text)) {
    // 兼容旧明文数据：不解密，直接返回。
    return text;
  }
  const [ivHex, authTagHex, ciphertext] = text.split(':');
  const key = getKey();
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  let decrypted = decipher.update(ciphertext, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

/**
 * 对密钥进行脱敏显示。
 * @param {string} key 
 * @returns {string}
 */
function maskKey(key) {
  return key ? '***' : '';
}

/**
 * 加密对象中的指定字段（浅拷贝，不修改原对象）。
 * 仅对非空且未加密的字段进行加密。
 * @param {Object} obj
 * @param {string[]} fields
 * @returns {Object}
 */
function encryptFields(obj, fields) {
  if (!obj || typeof obj !== 'object') return obj;
  const result = { ...obj };
  for (const field of fields) {
    if (result[field] && !isEncrypted(result[field])) {
      result[field] = encrypt(result[field]);
    }
  }
  return result;
}

/**
 * 解密对象中的指定字段（浅拷贝，不修改原对象）。
 * @param {Object} obj
 * @param {string[]} fields
 * @returns {Object}
 */
function decryptFields(obj, fields) {
  if (!obj || typeof obj !== 'object') return obj;
  const result = { ...obj };
  for (const field of fields) {
    if (result[field]) {
      result[field] = decrypt(result[field]);
    }
  }
  return result;
}

/**
 * 深度遍历对象，对所有名为 apiKey 的字段进行加密。
 * 不修改原对象。
 * @param {any} value
 * @returns {any}
 */
function encryptApiKeysDeep(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map(item => encryptApiKeysDeep(item));
  }
  if (typeof value === 'object') {
    const result = {};
    for (const [key, val] of Object.entries(value)) {
      if (key === 'apiKey' && typeof val === 'string' && val && !isEncrypted(val)) {
        result[key] = encrypt(val);
      } else {
        result[key] = encryptApiKeysDeep(val);
      }
    }
    return result;
  }
  return value;
}

/**
 * 深度遍历对象，对所有名为 apiKey 的字段进行解密。
 * 不修改原对象。
 * @param {any} value
 * @returns {any}
 */
function decryptApiKeysDeep(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return decrypt(value);
  if (Array.isArray(value)) {
    return value.map(item => decryptApiKeysDeep(item));
  }
  if (typeof value === 'object') {
    const result = {};
    for (const [key, val] of Object.entries(value)) {
      if (key === 'apiKey' && typeof val === 'string' && val) {
        result[key] = decrypt(val);
      } else {
        result[key] = decryptApiKeysDeep(val);
      }
    }
    return result;
  }
  return value;
}

/**
 * 深度遍历对象，对所有名为 apiKey 的字段进行脱敏。
 * 不修改原对象。
 * @param {any} value
 * @returns {any}
 */
function maskApiKeysDeep(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map(item => maskApiKeysDeep(item));
  }
  if (typeof value === 'object') {
    const result = {};
    for (const [key, val] of Object.entries(value)) {
      if (key === 'apiKey' && typeof val === 'string') {
        result[key] = maskKey(val);
      } else {
        result[key] = maskApiKeysDeep(val);
      }
    }
    return result;
  }
  return value;
}

module.exports = {
  encrypt,
  decrypt,
  isEncrypted,
  maskKey,
  encryptFields,
  decryptFields,
  encryptApiKeysDeep,
  decryptApiKeysDeep,
  maskApiKeysDeep
};
