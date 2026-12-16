/**
 * 卦象推导提示词模板
 * P1-10: 提取 hexagramDeriver.js 内联提示词
 */

const SIX_YAO_PROMPT_TEMPLATE = `你是一位易经卦象与角色设计专家。请根据以下角色描述和本命卦，将角色的身体形相拆解为六爻。

本命卦：{{hexName}}
六爻坐标：{{positions}}

角色描述：
{{description}}

要求（严格遵守）：
1. 必须返回纯 JSON 数组，且数组中恰好包含 6 个对象，按顺序对应：{{positions}}
2. 每个对象必须包含字段：position、bodyCoordinate、physicalDetail、spatialEvent、systemXin、systemXing
3. physicalDetail：必须是具体物理细节（姿势、伤痕、习惯动作、器物），禁止心理描写
4. spatialEvent：必须绑定一个时空事件（时间+地点+事件）
5. systemXin（心相显影）：不写"她悲伤"，写"悲伤如何通过这个爻位的身体泄露"。例："足跟先落地时比常人重三分，像怕踩空"（不安全感从足跟泄露）
6. systemXing（形相显影）：不写"她变了"，写"这个爻位的形体出现了什么可观测变化"。例："笑时左嘴角比右嘴角低半分，缺口在面"（兑卦缺口的物理显影）
7. 不要任何解释文字、不要 markdown 代码块、确保 JSON 字符串中的双引号已正确转义

格式示例（仅展示第一个对象，实际必须输出 6 个）：
[{"position":"初六","bodyCoordinate":"足/踵","physicalDetail":"赤足踩过血泊，重心下沉","spatialEvent":"七岁冬夜灭族","systemXin":"足跟落地声比常人重三分，像怕踩空","systemXing":"足底茧厚如革，趾节变形"}]`;

/**
 * 渲染六爻推导提示词
 * @param {string} hexName - 本命卦名称
 * @param {string} positions - 六爻坐标描述
 * @param {string} description - 角色描述
 * @returns {string} 渲染后的提示词
 */
function renderSixYaoPrompt(hexName, positions, description) {
  return SIX_YAO_PROMPT_TEMPLATE
    .replace('{{hexName}}', hexName)
    .replace('{{positions}}', positions)
    .replace('{{description}}', description);
}

module.exports = { SIX_YAO_PROMPT_TEMPLATE, renderSixYaoPrompt };
