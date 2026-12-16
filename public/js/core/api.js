/**
 * API核心模块 - 统一处理HTTP请求
 * @module Core/API
 * @description 提供统一的axios实例、请求拦截器和错误处理
 */

/**
 * 安全获取认证头（兼容 config.js 未加载的场景）
 * @returns {Object} 认证头对象
 */
function getAuthHeadersSafe() {
    // 优先使用全局 getAuthHeaders（config.js 定义）
    if (typeof getAuthHeaders === 'function') {
        return getAuthHeaders();
    }
    // 次选 window.getAuthHeaders
    if (typeof window !== 'undefined' && typeof window.getAuthHeaders === 'function') {
        return window.getAuthHeaders();
    }
    // 后备：通过 APP_CONFIG 读取统一 key（避免硬编码字符串）
    const keys = (typeof window !== 'undefined' && window.APP_CONFIG?.KEYS) || {};
    const token = typeof localStorage !== 'undefined'
        ? (localStorage.getItem(keys.TOKEN) || localStorage.getItem(keys._LEGACY?.AUTH_TOKEN) || localStorage.getItem(keys._LEGACY?.TOKEN))
        : null;
    const userId = typeof localStorage !== 'undefined' ? localStorage.getItem(keys.USER_ID) : null;
    const headers = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;
    if (userId) headers['X-User-Id'] = userId;
    return headers;
}

/**
 * API配置对象
 * @constant {Object}
 */
// 使用统一配置模块中的 API_BASE（如果已加载）
const API_CONFIG = {
    BASE_URL: (typeof window !== 'undefined' && window.APP_CONFIG?.API_BASE) || (window.location.origin + '/api'),
    TIMEOUT: 30000,
    RETRY_COUNT: 3,
    RETRY_DELAY: 1000
};

/**
 * 自定义API错误类
 * @class APIError
 * @extends Error
 */
class APIError extends Error {
    /**
     * @param {string} message - 错误消息
     * @param {number} statusCode - HTTP状态码
     * @param {Object} data - 错误详情
     */
    constructor(message, statusCode = 500, data = null) {
        super(message);
        this.name = 'APIError';
        this.statusCode = statusCode;
        this.data = data;
        this.timestamp = new Date().toISOString();
    }
}

/**
 * 网络请求队列（用于管理并发请求）
 * @type {Map<string, Promise>}
 */
const requestQueue = new Map();

/**
 * 构建完整URL
 * @param {string} endpoint - API端点
 * @returns {string} 完整URL
 */
function buildURL(endpoint) {
    // 动态读取全局 API_BASE，确保即使 app-config.js 后加载也能生效
    const dynamicBase = (typeof window !== 'undefined' && window.APP_CONFIG?.API_BASE) 
      || window.API_BASE 
      || API_CONFIG.BASE_URL;
    const base = endpoint.startsWith('http') ? '' : dynamicBase;
    return `${base}${endpoint}`;
}

/**
 * 序列化请求体
 * @param {*} body - 请求体
 * @returns {string} JSON字符串
 */
function serializeBody(body) {
    if (body === null || body === undefined) return null;
    if (typeof body === 'string') return body;
    return JSON.stringify(body);
}

/**
 * 延迟函数（用于重试）
 * @param {number} ms - 毫秒
 * @returns {Promise<void>}
 */
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * 执行HTTP请求（带重试机制）
 * @param {string} endpoint - API端点
 * @param {Object} options - fetch选项（可含 timeout 字段覆盖默认超时）
 * @param {number} retryCount - 剩余重试次数
 * @param {boolean} [_skipDedup=false] - 内部参数：重试时跳过去重队列，避免自引用 Promise 死锁
 * @returns {Promise<any>} 响应数据
 * @throws {APIError}
 */
async function executeRequest(endpoint, options = {}, retryCount = API_CONFIG.RETRY_COUNT, _skipDedup = false) {
    const url = buildURL(endpoint);
    const requestKey = `${options.method || 'GET'}_${url}_${JSON.stringify(options.body)}`;

    // 检查重复请求（重试调用跳过去重，避免自引用 Promise 死锁）
    if (!_skipDedup && requestQueue.has(requestKey)) {
        return requestQueue.get(requestKey);
    }

    // 提取自定义选项，不传给 fetch
    const { timeout, ...fetchOptions } = options;
    const requestTimeout = timeout || API_CONFIG.TIMEOUT;

    const requestPromise = (async () => {
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), requestTimeout);

            const response = await fetch(url, {
                ...fetchOptions,
                signal: controller.signal,
                headers: {
                    'Content-Type': 'application/json',
                    ...getAuthHeadersSafe(),
                    ...fetchOptions.headers
                }
            });
            
            clearTimeout(timeoutId);
            
            // 处理HTTP错误
            if (!response.ok) {
                let errorData;
                try {
                    errorData = await response.json();
                } catch {
                    errorData = { message: response.statusText };
                }
                
                // [AUTH-401] 统一处理认证失败：触发全局事件，由主窗口显示登录覆盖层
                if (response.status === 401 || response.status === 403) {
                    if (typeof window !== 'undefined') {
                        window.dispatchEvent(new CustomEvent('api:auth-required', {
                            detail: { status: response.status, endpoint, message: errorData.message }
                        }));
                    }
                }
                
                throw new APIError(
                    errorData.message || `HTTP ${response.status}`,
                    response.status,
                    errorData
                );
            }
            
            // 解析响应
            const contentType = response.headers.get('content-type');
            if (contentType && contentType.includes('application/json')) {
                return await response.json();
            }
            return await response.text();
            
        } catch (error) {
            // 检测 CORS 错误，避免无效重试
            const isCorsError = error.name === 'TypeError' && 
                /CORS|blocked by|access control|cross-origin|ERR_FAILED|ERR_CONNECTION|ERR_NETWORK|Failed to fetch/i.test(error.message);
            
            // 重试逻辑：CORS 错误不重试，其他网络错误（如超时）重试
            // 重试时传 _skipDedup=true，避免命中 queue 去重返回原 promise 造成自引用死锁
            if (retryCount > 0 && !isCorsError && (error.name === 'TypeError' || error.name === 'AbortError')) {
                await delay(API_CONFIG.RETRY_DELAY * (API_CONFIG.RETRY_COUNT - retryCount + 1));
                return executeRequest(endpoint, options, retryCount - 1, true);
            }

            if (error instanceof APIError) throw error;
            throw new APIError(error.message, 0, null);
        } finally {
            if (!_skipDedup) requestQueue.delete(requestKey);
        }
    })();

    if (!_skipDedup) {
        requestQueue.set(requestKey, requestPromise);
    }
    return requestPromise;
}

/**
 * API请求对象 - 提供HTTP方法封装
 * @namespace API
 */
const API = {
    /**
     * GET请求
     * @param {string} endpoint - API端点
     * @param {Object} params - URL参数
     * @returns {Promise<any>}
     */
    get(endpoint, params = {}) {
        const queryString = Object.entries(params)
            .filter(([, v]) => v !== undefined && v !== null)
            .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
            .join('&');
        const url = queryString ? `${endpoint}?${queryString}` : endpoint;
        return executeRequest(url, { method: 'GET' });
    },
    
    /**
     * POST请求
     * @param {string} endpoint - API端点
     * @param {Object} data - 请求体
     * @param {Object} [opts] - 额外选项（如 { timeout: 90000 } 覆盖默认 30s 超时）
     * @returns {Promise<any>}
     */
    post(endpoint, data, opts = {}) {
        return executeRequest(endpoint, {
            method: 'POST',
            body: serializeBody(data),
            timeout: opts.timeout
        });
    },

    /**
     * PUT请求
     * @param {string} endpoint - API端点
     * @param {Object} data - 请求体
     * @param {Object} [opts] - 额外选项（如 { timeout: 90000 } 覆盖默认 30s 超时）
     * @returns {Promise<any>}
     */
    put(endpoint, data, opts = {}) {
        return executeRequest(endpoint, {
            method: 'PUT',
            body: serializeBody(data),
            timeout: opts.timeout
        });
    },
    
    /**
     * DELETE请求
     * @param {string} endpoint - API端点
     * @returns {Promise<any>}
     */
    delete(endpoint) {
        return executeRequest(endpoint, { method: 'DELETE' });
    },
    
    /**
     * 上传文件
     * @param {string} endpoint - API端点
     * @param {FormData} formData - 表单数据
     * @param {Function} onProgress - 进度回调
     * @returns {Promise<any>}
     */
    upload(endpoint, formData, onProgress) {
        return new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            
            xhr.upload.addEventListener('progress', (e) => {
                if (e.lengthComputable && onProgress) {
                    onProgress((e.loaded / e.total) * 100);
                }
            });
            
            xhr.addEventListener('load', () => {
                if (xhr.status >= 200 && xhr.status < 300) {
                    try {
                        resolve(JSON.parse(xhr.responseText));
                    } catch {
                        resolve(xhr.responseText);
                    }
                } else {
                    reject(new APIError(xhr.statusText, xhr.status));
                }
            });
            
            xhr.addEventListener('error', () => {
                reject(new APIError('Network error', 0));
            });
            
            xhr.open('POST', buildURL(endpoint));
            const token = localStorage.getItem('galgame_token');
            if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
            xhr.send(formData);
        });
    }
};

/**
 * 响应处理器 - 统一处理API响应
 * @namespace ResponseHandler
 */
const ResponseHandler = {
    /**
     * 成功响应
     * @param {any} data - 响应数据
     * @param {string} message - 成功消息
     * @returns {Object} 标准成功格式
     */
    success(data, message = '操作成功') {
        return { success: true, data, message };
    },
    
    /**
     * 错误响应
     * @param {string} message - 错误消息
     * @param {number} code - 错误码
     * @returns {Object} 标准错误格式
     */
    error(message, code = 500) {
        return { success: false, message, code };
    },
    
    /**
     * 处理列表数据（带分页）
     * @param {Array} list - 数据列表
     * @param {Object} pagination - 分页信息
     * @returns {Object} 标准列表格式
     */
    list(list = [], pagination = {}) {
        return {
            success: true,
            data: list,
            pagination: {
                page: pagination.page || 1,
                limit: pagination.limit || 20,
                total: pagination.total || list.length,
                ...pagination
            }
        };
    }
};

// 浏览器环境导出
if (typeof window !== 'undefined') {
    window.API = API;
    window.APIError = APIError;
    window.API_CONFIG = API_CONFIG;
    window.ResponseHandler = ResponseHandler;
}

// Node.js 环境导出
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { API, APIError, API_CONFIG, ResponseHandler };
}
