const Logger = require('../utils/logger');
// ★D-8 义①（2026-09-30 已批）：号 → 中文单字**不再自带一份**，一律接权威派生表
//   （权威声明 = docs/会典/66-世界数据治理层/04-天象与世界状态治理.md §3.2.1；根 = config/time-hierarchy.js 的
//    LAYER_ORDER + TIME_HIERARCHY.LAYER_NAMES）
const { LAYER_LABEL_BY_NUM } = require('../config/time-hierarchy');

/**
 * TODO-0521-L5PLUS: 当前仅支持 L1~L4（辰/日/月/年）链路查询。
 * L5+（世/运/会/元）凝练引擎未实现，链路自然不存在。
 * 等 condenserQueue 支持 L5+ 后，本服务自动兼容，无需修改。
 */

/**
 * 凝练链路服务
 * 职责：从任意珠子出发，递归构建凝练链路树
 * 链路方向：
 *   - up (溯源): 向下追查来源珠子（辰→日→月→年的逆序）
 *   - down (追向): 向上追查去向珠子（年→月→日→辰的逆序）
 *   - both (双向): 同时返回 up + down
 */
class CondensationChainService {
  constructor() {
    // ★D-8 义①：原名 `this.LAYER_NAMES`（号→中文）已撤 —— 值 9/9 与 D-8 前逐键同值
    //   （含 0:'刻'：权威派生表自带该键），只是改为**接权威派生表**（判例㉑ 单入口）。
    //   ★"LAYER_NAMES" 这个名字自此只许出现在权威表（`TIME_HIERARCHY.LAYER_NAMES` = 英文名→中文单字）上。
    this.LAYER_LABEL_BY_NUM = LAYER_LABEL_BY_NUM;
    this.LAYER_COLORS = {
      0: '#6b7280', 1: '#60a5fa', 2: '#4ade80', 3: '#facc15',
      4: '#f87171', 5: '#2dd4bf', 6: '#818cf8', 7: '#a78bfa', 8: '#c084fc'
    };
  }

  /**
   * 构建凝练链路树
   * @param {String} entryId - 起始珠子 ID
   * @param {String} direction - 'up'|'down'|'both'
   * @param {Number} depth - 递归深度限制（默认3）
   * @param {Boolean} includeData - 是否包含完整 flesh/yaoProfile
   * @returns {Object} 链路树对象
   */
  async buildChain(entryId, direction = 'both', depth = 3, includeData = false) {
    try {
      const { ChronicleV2 } = require('../models');
      const root = await ChronicleV2.findOne({ entryId }).lean();
      
      if (!root) {
        return { error: '珠子不存在', entryId };
      }

      const result = {
        chainRoot: this._sanitizeNode(root, includeData)
      };

      // 并行查询上下游
      const promises = [];
      if (direction === 'up' || direction === 'both') {
        promises.push(
          this._buildUpTree(root, depth - 1, includeData)
            .then(ancestors => { result.ancestors = ancestors; })
        );
      }
      if (direction === 'down' || direction === 'both') {
        promises.push(
          this._buildDownTree(root, depth - 1, includeData)
            .then(descendants => { result.descendants = descendants; })
        );
      }

      await Promise.all(promises);

      // 统计信息
      result.stats = this._calculateStats(result);

      return result;
    } catch (err) {
      Logger.error('[CondensationChain] 构建链路失败:', err.message);
      throw err;
    }
  }

  /**
   * 向上溯源（找下级来源）
   * 辰 ← 日 ← 月 ← 年 的查询方向
   */
  async _buildUpTree(bead, remainingDepth, includeData) {
    if (remainingDepth < 0 || !bead.condensedFrom?.length) {
      return [];
    }

    const { ChronicleV2 } = require('../models');
    
    // 批量查询所有子节点（避免 N+1）
    const children = await ChronicleV2.find({
      entryId: { $in: bead.condensedFrom }
    })
    .sort({
      'spacetime.year': 1,
      'spacetime.month': 1,
      'spacetime.day': 1,
      'spacetime.hour': 1
    })
    .lean();

    // 并行递归构建每个子节点的下级
    const childTrees = await Promise.all(
      children.map(child => this._buildChildTree(child, remainingDepth - 1, includeData, 'up'))
    );

    return childTrees;
  }

  /**
   * 向下追向（找上级去向）
   * 年 → 月 → 日 → 辰 的逆序查询方向
   */
  async _buildDownTree(bead, remainingDepth, includeData) {
    if (remainingDepth < 0 || !bead.condensedTo) {
      return [];
    }

    const { ChronicleV2 } = require('../models');
    const parent = await ChronicleV2.findOne({ entryId: bead.condensedTo }).lean();
    
    if (!parent) return [];

    return [await this._buildChildTree(parent, remainingDepth - 1, includeData, 'down')];
  }

  /**
   * 构建单个子节点树（含递归下级）
   */
  async _buildChildTree(child, remainingDepth, includeData, direction) {
    const node = this._sanitizeNode(child, includeData);
    
    // 继续递归
    if (direction === 'up') {
      node.children = await this._buildUpTree(child, remainingDepth, includeData);
    } else {
      node.children = await this._buildDownTree(child, remainingDepth, includeData);
    }
    
    node.hasChildren = node.children.length > 0;
    
    return node;
  }

  /**
   * 清洗节点数据（去掉敏感/冗余字段）
   * TD-P7B-2：基础字段含 layerStatus——凝练溯源面板冷热标记需要，避免前端额外查询
   */
  _sanitizeNode(bead, includeData) {
    const node = {
      entryId: bead.entryId,
      layer: bead.layer,
      layerType: bead.layerType,
      layerName: this.LAYER_LABEL_BY_NUM[bead.layer] || bead.layerType,
      summary: bead.summary || '(无摘要)',
      eventType: bead.eventType,
      spacetime: bead.spacetime || {},
      condensedFromCount: (bead.condensedFrom || []).length,
      condensedTo: bead.condensedTo || null,
      layerStatus: bead.beadManifest?.flesh?.layerStatus || 'hot',
      createdAt: bead.createdAt
    };

    // 包含象数侧写
    if (bead.yaoProfile?.hexagram) {
      node.yaoProfile = {
        hexagram: bead.yaoProfile.hexagram,
        hexagramSymbol: bead.yaoProfile.hexagramSymbol || '',
        yaoArray: bead.yaoProfile.yaoArray || [0,0,0,0,0,0]
      };
      if (process.env.FIELD_RESONANCE === '1') {
        if (bead.yaoProfile.yaoOffsets) node.yaoProfile.yaoOffsets = bead.yaoProfile.yaoOffsets;
        if (bead.yaoProfile.fieldHexagram) node.yaoProfile.fieldHexagram = bead.yaoProfile.fieldHexagram;
        if (bead.yaoProfile.wuxing) node.yaoProfile.wuxing = bead.yaoProfile.wuxing;
      }
    }

    // 完整数据模式（仅当 includeData=true）
    if (includeData) {
      node.flesh = bead.flesh || '';
      node.aura = bead.aura || '';
      node.yaoProfile = bead.yaoProfile;
      node.beadManifest = bead.beadManifest;
      node.experienceMeta = bead.experienceMeta;
    }

    return node;
  }

  /**
   * 计算统计信息
   */
  _calculateStats(result) {
    const stats = {
      totalNodes: 1, // root
      maxDepth: 0,
      layerDistribution: {}
    };

    const traverse = (nodes, depth) => {
      if (!nodes || !nodes.length) return;
      stats.maxDepth = Math.max(stats.maxDepth, depth);
      
      for (const node of nodes) {
        stats.totalNodes++;
        const lt = node.layerType || 'unknown';
        stats.layerDistribution[lt] = (stats.layerDistribution[lt] || 0) + 1;
        
        if (node.children?.length) {
          traverse(node.children, depth + 1);
        }
      }
    };

    if (result.ancestors?.length) traverse(result.ancestors, 1);
    if (result.descendants?.length) traverse(result.descendants, 1);

    return stats;
  }
}

module.exports = new CondensationChainService();
