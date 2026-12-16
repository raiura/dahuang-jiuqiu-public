/**
 * Settings 私有事件总线 (settingsEventBus)
 *
 * 职责边界：
 * - 本事件总线仅供 Settings.html 页面内部模块使用，属于 settings 模块私有通信层。
 * - 不抽象为通用 window.EventBus，避免与其他页面/全局命名空间耦合。
 *
 * 方案结论（V3 阶段 3）：保持私有（方案 A）
 * - 当前消费方全部位于 public/js/settings/modules/ 目录下：
 *   navigation、time-space、world、memory。
 * - 跨页面通信需求不迫切；若未来出现跨页面需求，再评估是否引入通用 EventBus。
 *
 * 稳定接口：
 * - on(event, callback)    订阅事件
 * - off(event, callback?)  取消订阅；若未传入 callback，则移除该事件下全部监听器
 * - emit(event, data?)     触发事件，单个回调异常不影响其他回调
 * - once(event, callback)  订阅事件，触发一次后自动取消
 * - list()                 获取已注册事件名列表（调试用）
 * - listenerCount(event)   获取指定事件监听器数量（调试用）
 *
 * 注意事项：
 * - 当前消费方均在脚本加载时立即订阅，未在页面卸载时执行 off() 清理。
 *   在单页 settings 场景下风险可控，但热重载或重复引入脚本可能导致重复监听。
 * - 事件名使用 page:switch:<pageId> 命名空间，统一由 navigation 模块在 switchToPage 中触发。
 */

(function() {
    'use strict';

    const VERSION = '1.0.0';
    const events = {};

    window.settingsEventBus = {
        version: VERSION,

        /**
         * 订阅事件
         * @param {string} event - 事件名
         * @param {Function} callback - 回调函数
         */
        on(event, callback) {
            if (!event || typeof callback !== 'function') return this;
            if (!events[event]) events[event] = [];
            events[event].push(callback);
            return this;
        },

        /**
         * 取消订阅事件
         * @param {string} event - 事件名
         * @param {Function} [callback] - 回调函数；省略时移除该事件下全部监听器
         */
        off(event, callback) {
            if (!event || !events[event]) return this;
            if (!callback) {
                delete events[event];
                return this;
            }
            events[event] = events[event].filter(cb => cb !== callback);
            if (events[event].length === 0) {
                delete events[event];
            }
            return this;
        },

        /**
         * 触发事件
         * @param {string} event - 事件名
         * @param {*} [data] - 事件数据
         */
        emit(event, data) {
            if (!event || !events[event]) return this;
            events[event].slice().forEach(callback => {
                try {
                    callback(data);
                } catch (err) {
                    console.error('[SettingsEventBus] Error handling event', event, err);
                }
            });
            return this;
        },

        /**
         * 订阅事件，触发一次后自动取消
         * @param {string} event - 事件名
         * @param {Function} callback - 回调函数
         */
        once(event, callback) {
            if (!event || typeof callback !== 'function') return this;
            const wrapper = (data) => {
                this.off(event, wrapper);
                callback(data);
            };
            this.on(event, wrapper);
            return this;
        },

        /**
         * 获取已注册事件列表（调试用）
         * @returns {string[]}
         */
        list() {
            return Object.keys(events);
        },

        /**
         * 获取指定事件的监听器数量（调试用）
         * @param {string} event - 事件名
         * @returns {number}
         */
        listenerCount(event) {
            return (event && events[event]) ? events[event].length : 0;
        }
    };

    console.log('[SettingsEvents] Event bus initialized (version:', VERSION, ')');
})();
