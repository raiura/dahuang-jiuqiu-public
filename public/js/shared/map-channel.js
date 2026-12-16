/**
 * MapChannel - 主窗口与地图窗口的实时同步通道
 *
 * 基于 BroadcastChannel API，实现同源多窗口广播。
 * 频道按 saveId 隔离，避免不同存档串扰。
 *
 * 事件类型：
 *   time-advanced      — 时辰推进（主窗口 advanceTime 后广播）
 *   scene-moved        — 场景移动（主窗口 moveToScene 后广播）
 *   celestial-updated  — 天象更新（主窗口 refreshCelestialData 后广播）
 *   save-switched      — 存档切换（主窗口 onSaveSelect 后广播）
 *
 * 用法（主窗口，广播方）：
 *   MapChannel.init(saveId);
 *   MapChannel.broadcast('time-advanced', { newGameTime, ... });
 *
 * 用法（map-window，订阅方）：
 *   MapChannel.init(saveId);
 *   MapChannel.subscribe('time-advanced', (payload) => { ... });
 */
(function(global) {
    'use strict';

    var CHANNEL_PREFIX = 'dhjq-map-sync-';
    var channel = null;
    var currentSaveId = null;
    var handlers = {};  // eventType -> Set<handler>

    function init(saveId) {
        if (currentSaveId === saveId && channel) return;
        destroy();
        if (!saveId) return;
        if (typeof global.BroadcastChannel === 'undefined') {
            console.warn('[MapChannel] BroadcastChannel 不被支持，实时同步降级为关闭');
            return;
        }
        currentSaveId = saveId;
        channel = new global.BroadcastChannel(CHANNEL_PREFIX + saveId);
        channel.onmessage = function(event) {
            var msg = event.data || {};
            var eventType = msg.eventType;
            var payload = msg.payload;
            var timestamp = msg.timestamp;
            var set = handlers[eventType];
            if (set) {
                set.forEach(function(h) {
                    try { h(payload, timestamp); }
                    catch(e) { console.error('[MapChannel] handler error for ' + eventType + ':', e); }
                });
            }
        };
    }

    function broadcast(eventType, payload) {
        if (!channel) {
            console.warn('[MapChannel] 未初始化，无法广播:', eventType);
            return;
        }
        channel.postMessage({
            eventType: eventType,
            payload: payload,
            timestamp: Date.now()
        });
    }

    function subscribe(eventType, handler) {
        if (!handlers[eventType]) handlers[eventType] = new Set();
        handlers[eventType].add(handler);
        return function unsubscribe() {
            var set = handlers[eventType];
            if (set) set.delete(handler);
        };
    }

    function destroy() {
        if (channel) {
            channel.close();
            channel = null;
        }
        currentSaveId = null;
    }

    global.MapChannel = {
        init: init,
        broadcast: broadcast,
        subscribe: subscribe,
        destroy: destroy
    };
})(window);
