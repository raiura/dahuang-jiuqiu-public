/**
 * EvolutionRuleRegistry — NPC 演化规则注册表
 *
 * 职责：
 *   1. 读取 backend/config/evolution-rules/_index.json
 *   2. 按 priority 排序并缓存已启用的规则插件
 *   3. 把对应 JSON 配置挂载到 RuleClass.config
 *   4. 提供 getRules() / getRule(ruleId) 接口
 */

const fs = require('fs');
const path = require('path');
const Logger = require('../../utils/logger');

class EvolutionRuleRegistry {
  constructor() {
    this._rules = [];
    this._loadRules();
  }

  _loadRules() {
    const indexPath = path.join(__dirname, '..', '..', 'config', 'evolution-rules', '_index.json');
    let index = { rules: [] };
    try {
      index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    } catch (err) {
      Logger.error('[EvolutionRuleRegistry] 规则索引加载失败:', err.message);
      return;
    }

    const baseDir = path.dirname(indexPath);

    for (const item of index.rules || []) {
      if (!item.enabled) continue;

      let RuleClass = null;
      try {
        RuleClass = require(path.resolve(baseDir, item.file));
      } catch (loadErr) {
        Logger.warn(`[EvolutionRuleRegistry] 规则 ${item.ruleId} 插件加载失败:`, loadErr.message);
        continue;
      }

      const meta = RuleClass.meta || {};

      // 加载规则对应的 JSON 配置并挂载到插件类
      if (item.configPath) {
        const cfgPath = path.resolve(baseDir, item.configPath);
        try {
          RuleClass.config = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        } catch (cfgErr) {
          Logger.warn(`[EvolutionRuleRegistry] 规则 ${item.ruleId} 配置加载失败，使用空配置:`, cfgErr.message);
          RuleClass.config = {};
        }
      } else {
        RuleClass.config = RuleClass.config || {};
      }

      this._rules.push({
        ruleId: meta.ruleId || item.ruleId,
        priority: meta.priority ?? item.priority ?? 999,
        RuleClass
      });
    }

    this._rules.sort((a, b) => a.priority - b.priority);
  }

  getRules() {
    return this._rules.map(r => r.RuleClass);
  }

  getRule(ruleId) {
    const found = this._rules.find(r => r.ruleId === ruleId);
    return found ? found.RuleClass : null;
  }
}

const registry = new EvolutionRuleRegistry();
// 导出单例的同时保留类，方便测试构造新实例
registry.EvolutionRuleRegistry = EvolutionRuleRegistry;
module.exports = registry;
