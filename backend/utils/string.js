/**
 * 字符串工具函数
 */

/**
 * 转义正则表达式特殊字符，防止ReDoS和异常行为
 */
function escapeRegExp(string) {
  if (!string) return '';
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = { escapeRegExp };
