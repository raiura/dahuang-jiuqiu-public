/**
 * TemplateAssembler — 模板组装与渲染引擎（B07）
 *
 * 职责：
 *   1. 维护模板注册表（段落类型 → 渲染器）
 *   2. 根据上下文选择模板变体
 *   3. 渲染最终 Prompt 字符串
 *
 * 与 DialoguePromptBuilder 的关系：
 *   - DialoguePromptBuilder: 决定「放什么内容」（内容选择）
 *   - TemplateAssembler: 决定「怎么呈现」（格式与模板选择）
 */
class TemplateAssembler {
  static _registry = new Map();

  /**
   * 注册模板渲染器
   *
   * @param {String} sectionType — 段落类型标识，如 'system', 'worldbook', 'celestial'
   * @param {Function} renderer — 渲染函数 (sectionData, context) => String
   * @param {Object} options — { priority: Number, condition: Function }
   */
  static register(sectionType, renderer, options = {}) {
    if (!this._registry.has(sectionType)) {
      this._registry.set(sectionType, []);
    }
    const renderers = this._registry.get(sectionType);
    renderers.push({ renderer, priority: options.priority || 0, condition: options.condition || null });
    // 按优先级排序（数值越小越靠前）
    renderers.sort((a, b) => a.priority - b.priority);
  }

  /**
   * 渲染完整 Prompt
   *
   * @param {Array} sections — 结构化段落数组
   *   每个元素: { type: String, content: String, metadata: Object }
   * @param {Object} context — 渲染上下文
   * @returns {String} 最终渲染后的 Prompt 字符串
   */
  static assemble(sections, context = {}) {
    if (!sections || sections.length === 0) return '';

    const parts = [];
    for (const section of sections) {
      const rendered = this._renderSection(section, context);
      if (rendered && rendered.trim()) {
        parts.push(rendered);
      }
    }

    return parts.join('\n\n');
  }

  /**
   * 渲染单个段落
   * @private
   */
  static _renderSection(section, context) {
    const { type, content, metadata = {} } = section;
    const renderers = this._registry.get(type) || [];

    // 优先尝试有条件且条件满足的渲染器
    for (const entry of renderers) {
      if (!entry.condition || !entry.condition(context)) continue;
      try {
        return entry.renderer({ content, ...metadata }, context);
      } catch (e) {
        continue;
      }
    }

    // 再尝试无条件渲染器
    for (const entry of renderers) {
      if (entry.condition) continue;
      try {
        return entry.renderer({ content, ...metadata }, context);
      } catch (e) {
        continue;
      }
    }

    // 没有注册渲染器，直接返回 content
    return content || '';
  }

  /**
   * 清空注册表（用于测试）
   */
  static clear() {
    this._registry.clear();
  }
}

// ═══════════════════════════════════════════
// 默认模板注册
// ═══════════════════════════════════════════

// 1. 系统定位
TemplateAssembler.register('system', (data) => data.content, { priority: 0 });

// 2. 时间线存档
TemplateAssembler.register('timeline', (data) => data.content, { priority: 1 });

// 3. 世界书
TemplateAssembler.register('worldbook', (data) => `【世界书·基础设定】\n${data.content}`, { priority: 2 });

// 4. 当前时空
TemplateAssembler.register('spacetime', (data) => {
  const parts = [`【当前时空】`, data.timeDisplay, `地点：${data.locationName}`];
  if (data.atmosphere) parts.push(`氛围：${data.atmosphere}`);
  return parts.join('\n');
}, { priority: 3 });

// 5. 天象
TemplateAssembler.register('celestial', (data) => {
  const c = data.celestial.composite;
  const parts = [`【天象】`, c.description];
  if (data.momentHexagram) {
    parts.push(`【此地此刻·${data.momentHexagram.alias || data.momentHexagram.name}${data.momentHexagram.symbol || ''}】`);
    parts.push(data.momentHexagram.imagery);
  }
  parts.push(`【${data.celestial.layers.hour.branch}时·${data.celestial.layers.hour.element}旺】`);
  return parts.join('\n');
}, { priority: 4 });

// 6. 场域·物位
TemplateAssembler.register('objectField', (data) => data.content, { priority: 5 });

// 7. 先天八字
TemplateAssembler.register('bazi', (data) => data.content.join('\n'), { priority: 6 });

// 8. 皇极经世书·六维时空
TemplateAssembler.register('chronicle', (data) => `【皇极经世书·六维时空】\n${data.content}`, { priority: 7 });

// 9. 皇极经世书·场景志
TemplateAssembler.register('sceneChronicle', (data) => `【皇极经世书·场景志】\n${data.content}`, { priority: 8 });

// 10. 移动辰珠
TemplateAssembler.register('movementBead', (data) => `【移动辰珠】\n${data.content}`, { priority: 9 });

// 11. 应物视角
TemplateAssembler.register('objectPerspective', (data) => `${data.title}\n${data.content}`, { priority: 10 });

// 12. 象场感应
TemplateAssembler.register('experience', (data) => data.content, { priority: 11 });

// 13. 场景感应
TemplateAssembler.register('sceneExperience', (data) => data.content, { priority: 12 });

// 14. 核心记忆（TD-DUALPATH P0 定音项③：标题统一【核心记忆】——原【核心洞察】）
TemplateAssembler.register('memoryCore', (data) => `【核心记忆】\n${data.content}`, { priority: 13 });

// 15. 历史精炼
TemplateAssembler.register('memoryLong', (data) => `【历史精炼】\n${data.content}`, { priority: 14 });

// 16. 当前对话
TemplateAssembler.register('memoryShort', (data) => `【当前对话】\n${data.content}`, { priority: 15 });

// 17. 玩家角色
TemplateAssembler.register('playerCharacter', (data) => `【玩家角色】\n${data.content}`, { priority: 16 });

// 18. NPC 设定（多 NPC 变体，条件优先）
TemplateAssembler.register('npcCharacter', (data, context) => {
  if (context.multiNPC && context.multiNPC.length > 1) {
    return `【在场角色】\n${context.multiNPC.map(n => `· ${n.name}: ${n.brief}`).join('\n')}`;
  }
  return `【当前角色】\n${data.content}`;
}, {
  priority: 17,
  condition: (context) => context.multiNPC && context.multiNPC.length > 1
});

// 19. NPC 设定（单 NPC 默认）
TemplateAssembler.register('npcCharacter', (data) => `【当前角色】\n${data.content}`, { priority: 17 });

// 20. 用户输入
TemplateAssembler.register('userInput', (data) => `【用户输入】\n${data.content}`, { priority: 18 });

// 21. 角色当前状态
TemplateAssembler.register('characterStats', (data) => `【角色当前状态】\n${data.content}`, { priority: 19 });

// 22. 输出要求
TemplateAssembler.register('outputRequirement', (data) => data.content, { priority: 20 });

module.exports = TemplateAssembler;
