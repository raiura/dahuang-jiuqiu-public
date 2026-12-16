/**
 * AIConfigEditor 工具方法扩展
 * 提供 HTML 转义、API Key 清理等通用辅助函数。
 */

(function() {
    'use strict';

    if (typeof window === 'undefined' || !window.AIConfigEditor) {
        console.warn('[AIConfigEditorUtils] AIConfigEditor class not found');
        return;
    }

    const proto = window.AIConfigEditor.prototype;

    /**
     * 转义 HTML 特殊字符，防止 XSS。
     */
    proto.escapeHtml = function(text) {
        if (!text) return '';
        return String(text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    };

    /**
     * 清理 API Key 中的零宽字符、空白字符。
     */
    proto.sanitizeApiKey = function(value) {
        if (!value) return '';
        return String(value)
            .replace(/[\u200B-\u200D\uFEFF\u3000]/g, '')  // 零宽字符
            .replace(/[\n\r\t]/g, '')                     // 换行制表
            .replace(/\s/g, '')                           // 所有空格
            .trim();
    };
})();
