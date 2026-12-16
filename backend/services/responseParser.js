const config = require('../config');

/**
 * ResponseParser - AI 响应解析器（B07 从 dialogueService 提取）
 *
 * 职责：
 *   1. 将 AI 返回的原始文本解析为结构化段落数组
 *   2. 提取 [FAVOR]/[TRUST]/[MOOD] 控制命令
 *   3. 移除控制命令，返回干净文本
 */
class ResponseParser {
  /**
   * 解析 AI 响应文本为结构化段落数组
   *
   * 支持格式：
   *   1. **角色名**：对话内容（推荐）
   *   2. 角色名：对话内容
   *   3. 控制命令：[FAVOR:+5], [TRUST:+3], [MOOD:开心]
   *
   * @param {String} response - 原始 AI 响应文本
   * @param {Array<String>} knownCharacterNames - 已知的角色名称白名单
   * @returns {Array} - [{ type: String, content: String, commands: Object }]
   */
  static parse(response, knownCharacterNames = null) {
    if (!response || !response.trim()) {
      return this.getDefaultResponse();
    }

    const parts = [];
    const characterNames = (knownCharacterNames && knownCharacterNames.length > 0)
      ? knownCharacterNames
      : config.defaults.characters.map(c => c.name);

    // TD-P8A · DEBT-22：行首角色标注强制分段（白名单约束）
    // AI 按格式契约以单换行连写多角色发言时（**林婉**：...\n**陆苍雪**：...），
    // 按空行拆段会把后续角色的发言吞进前一段。行首角色标注前补空行，确保一人一 segment。
    // 仅对白名单角色名分段——不误伤 **对话：** 等 section 标题段落（其逐行解析逻辑依赖标题与内容同段）。
    const escapedNames = characterNames.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const nameAlt = escapedNames.join('|');
    const segmentPattern = new RegExp('\\n(?=\\s*(?:\\*\\*(?:' + nameAlt + ')\\*\\*|\\[(?:' + nameAlt + ')\\]|「(?:' + nameAlt + ')」)\\s*[：:])', 'g');
    const segmented = response.replace(segmentPattern, '\n\n');
    const paragraphs = segmented.split(/\n{2,}/).filter(p => p.trim());

    for (const paragraph of paragraphs) {
      const lines = paragraph.split(/\n+/).filter(line => line.trim());
      if (lines.length === 0) continue;

      const firstLine = lines[0].trim();
      let matched = false;
      let content = lines.join('\n');

      // 【去数值化 · 核心哲学】DC-01 修复
      // 大荒九丘不再使用 [FAVOR]/[TRUST]/[MOOD] 等数值控制指令。
      // 关系变化完全交给 Chronicle V2 的叙事化记录 + 缘相标签体现，
      // 用"亲近""疏远""信任""猜疑"等叙事语言替代 +5/-3 的数值反馈。
      // extractControlCommands / removeControlCommands 保留为兼容方法（始终返回空值 / 原文本），
      // 确保旧版 AI 即使仍输出这些标记也不会影响系统行为。
      const commands = { favorDelta: 0, trustDelta: 0, newMood: null };

      // 尝试匹配 **角色名** 格式
      for (const name of characterNames) {
        const tag = `**${name}**`;
        if (firstLine.includes(tag)) {
          content = content.replace(tag, '').trim();
          content = content.replace(/\*\*$/, '').trim();
          // 移除开头的冒号
          content = content.replace(/^[：:]\s*/, '');

          parts.push({
            type: name,
            content: content,
            commands: commands
          });
          matched = true;
          break;
        }
      }

      if (!matched) {
        // 尝试匹配 角色名： 格式
        for (const name of characterNames) {
          const regex = new RegExp(`^\\s*${name}[：:]`);
          if (regex.test(firstLine)) {
            content = content.replace(regex, '').trim();
            parts.push({
              type: name,
              content: content,
              commands: commands
            });
            matched = true;
            break;
          }
        }
      }

      if (!matched) {
        // 尝试匹配 **角色名**[动作]：格式
        const actionPattern = /^\*\*([^*]+)\*\*\s*\[([^\]]+)\]\s*[：:]/;
        const actionMatch = firstLine.match(actionPattern);
        if (actionMatch) {
          const name = actionMatch[1];
          if (characterNames.includes(name)) {
            content = content.replace(actionPattern, '').trim();
            parts.push({
              type: name,
              content: `[${actionMatch[2]}]\n${content}`,
              commands: commands
            });
            matched = true;
          }
        }
      }

      if (!matched) {
        // TD-P8A · DEBT-22 变体识别（白名单约束，防误伤非角色括号）：
        //   [角色名] 内容 / [角色名]：内容 / 「角色名」内容 / 「角色名」：内容
        const variantMatch = firstLine.match(/^\s*(?:\[([^\]]{1,10})\]|「([^」]{1,10})」)\s*[：:]?\s*/);
        if (variantMatch) {
          const name = variantMatch[1] || variantMatch[2];
          if (characterNames.includes(name)) {
            const strippedFirst = firstLine.replace(variantMatch[0], '').trim();
            content = [strippedFirst, ...lines.slice(1)].join('\n').trim();
            parts.push({
              type: name,
              content: content,
              commands: commands
            });
            matched = true;
          }
        }
      }

      if (!matched) {
        // 检查是否是段落标题（如 **对话：**）内部包含角色对话
        const sectionPattern = /^\*\*(环境描写|旁白|对话|场景|动作|剧情|事件)\*\*\s*[：:]?/;
        const sectionMatch = firstLine.match(sectionPattern);

        if (sectionMatch && lines.length > 1) {
          // 这是带标题的段落，逐行解析内部内容
          let hasRoleContent = false;

          for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            let lineMatched = false;

            // 尝试匹配 **角色名**[动作]：格式 或 **角色名**（动作）：格式
            const actionPattern = /^\*\*([^*]+)\*\*\s*(?:\[([^\]]+)\]|（([^）]+)）)\s*[：:]/;
            const actionMatch = line.match(actionPattern);
            if (actionMatch) {
              const name = actionMatch[1];
              if (characterNames.includes(name)) {
                let lineContent = line.replace(actionPattern, '').trim();
                const action = actionMatch[2] || actionMatch[3];
                if (action) {
                  lineContent = `[${action}]\n${lineContent}`;
                }
                parts.push({
                  type: name,
                  content: lineContent,
                  commands: commands
                });
                lineMatched = true;
                hasRoleContent = true;
              }
            }

            // 尝试匹配 **角色名**：格式
            if (!lineMatched) {
              for (const name of characterNames) {
                const tag = `**${name}**`;
                if (line.startsWith(tag)) {
                  let lineContent = line.replace(tag, '').trim();
                  lineContent = lineContent.replace(/^[：:]\s*/, '');
                  if (lineContent) {
                    parts.push({
                      type: name,
                      content: lineContent,
                      commands: commands
                    });
                    lineMatched = true;
                    hasRoleContent = true;
                  }
                  break;
                }
              }
            }

            // 尝试匹配 角色名：格式
            if (!lineMatched) {
              for (const name of characterNames) {
                const regex = new RegExp(`^\\s*${name}[：:]`);
                if (regex.test(line)) {
                  const lineContent = line.replace(regex, '').trim();
                  if (lineContent) {
                    parts.push({
                      type: name,
                      content: lineContent,
                      commands: commands
                    });
                    lineMatched = true;
                    hasRoleContent = true;
                  }
                  break;
                }
              }
            }
          }

          // 如果没有找到任何角色内容，整个段落作为旁白
          if (!hasRoleContent) {
            content = content.replace(sectionPattern, '').trim();
            if (content) {
              parts.push({
                type: '旁白',
                content: content,
                commands: commands
              });
            }
          }
        } else {
          // GW-022 方案B（2026-08-24 雷实测「旁白混发言全成旁白」钓出）：小说体引语兜底——
          // AI 在亲密/叙事场景倾向小说体（旁白叙述+「她说：『……』」引语嵌入），行首无角色标注无法归属
          // → 整段落旁白，角色发言丢失。提取规则：引语前 N 字内的 角色名/她/他 + 说/道/开口/应/答/唤/斥
          // + 引号内直接引语 → 归属发言段；代词（她/他）仅单人场（在场唯一角色）归属，多人场要求显式角色名防错归。
          const QUOTE_PAT = /([^\s，。！？,。]{1,8}?)(?:说|道|开口|应|答|唤|斥|低语|叹)[：:]?\s*[「『\"“]([^」』\"”]{2,80})[」』\"”]/g;
          let quoteMatch;
          const quoteParts = [];
          let narrative = content;
          while ((quoteMatch = QUOTE_PAT.exec(content)) !== null) {
            const subject = quoteMatch[1].trim();
            const quote = quoteMatch[2];
            let speaker = null;
            if (characterNames.includes(subject)) speaker = subject;
            else if (characterNames.length === 1 && (subject === '她' || subject === '他')) speaker = characterNames[0];
            if (speaker) {
              quoteParts.push({ type: speaker, content: quote, commands: commands });
              narrative = narrative.replace(quoteMatch[0], '');
            }
          }
          if (quoteParts.length) {
            const trimmedNar = narrative.replace(/^\s*\*\*[\u4e00-\u9fa5]+\*\*\s*/, '').trim();
            if (trimmedNar) parts.push({ type: '旁白', content: trimmedNar, commands: commands });
            for (const qp of quoteParts) parts.push(qp);
          } else {
            // 作为旁白处理
            content = content.trim();
            content = content.replace(/^\s*\*\*[\u4e00-\u9fa5]+\*\*\s*/, '').trim();
            if (content) {
              parts.push({
                type: '旁白',
                content: content,
                commands: commands
              });
            }
          }
        }
      }
    }

    return parts;
  }

  /**
   * 【已废弃 · 去数值化】DC-01
   *
   * 大荒九丘核心哲学：关系变化不通过数值表达，而是通过 Chronicle V2 叙事化记录。
   * 此方法保留为兼容桩：始终返回空值，确保旧版 AI 即使输出 [FAVOR]/[TRUST]/[MOOD]
   * 标记也不会产生任何数值副作用。关系演进完全交给"缘相标签"与"象场感应"。
   *
   * @deprecated 自 2026-07-06 起废弃，保留仅用于向后兼容
   * @param {String} text
   * @returns {Object} - 始终返回 { favorDelta: 0, trustDelta: 0, newMood: null }
   */
  static extractControlCommands(text) {
    return { favorDelta: 0, trustDelta: 0, newMood: null };
  }

  /**
   * 【已废弃 · 去数值化】DC-01
   *
   * 原用于从 AI 响应中剥离 [FAVOR]/[TRUST]/[MOOD] 标记。
   * 去数值化后，这些标记即使出现也不再影响系统行为（extractControlCommands 始终返回空值），
   * 因此移除控制命令的操作也不再必要。保留为透传桩，确保兼容性。
   *
   * @deprecated 自 2026-07-06 起废弃
   * @param {String} text
   * @returns {String} 原文本（不做处理）
   */
  static removeControlCommands(text) {
    return text.trim();
  }

  /**
   * 获取默认响应（用于错误降级）
   */
  static getDefaultResponse() {
    return config.defaults.characters.map(char => ({
      type: char.name,
      content: `${char.name}静静地看着你，等待你的下文...`
    }));
  }
}

module.exports = ResponseParser;
