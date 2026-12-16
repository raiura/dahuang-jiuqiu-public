/**
 * 数据清理策略 - 防止内存存储无限增长
 * 为高频写入的集合设置上限，超出时自动清理旧数据
 */

const Logger = require('./logger');

// 各集合的清理配置
const CLEANUP_CONFIG = {
  dialogues: {
    maxTotal: 200,          // 全局最多保留 200 条对话历史
    sortField: 'createdAt', // 按创建时间排序
    description: '对话历史'
  },
  // SETTINGS-P2-2026-0722: memories 清理配置已随全链拆除移除
  user_saves: {
    maxPerUser: 30,         // 单个用户最多 30 个存档
    maxAutoSavePerUser: 10, // 单个用户自动存档最多 10 个
    sortField: 'updatedAt', // 按更新时间排序（旧的优先删除）
    description: '用户存档'
  }
};

class DataCleanup {
  /**
   * 清理指定集合
   * @param {string} collectionName - 集合名称
   * @param {MemoryStore} memoryStore - 内存存储实例
   */
  cleanupCollection(collectionName, memoryStore) {
    const config = CLEANUP_CONFIG[collectionName];
    if (!config) return; // 没有配置，跳过

    try {
      switch (collectionName) {
        case 'dialogues':
          this._cleanupDialogues(memoryStore, config);
          break;
        // SETTINGS-P2-2026-0722: memories 清理分支已随全链拆除移除
        case 'user_saves':
          this._cleanupUserSaves(memoryStore, config);
          break;
      }
    } catch (error) {
      Logger.error(`[DataCleanup] 清理 ${collectionName} 失败:`, error.message);
    }
  }

  /**
   * 清理对话历史 - 保留最新的 N 条
   */
  _cleanupDialogues(memoryStore, config) {
    const collection = memoryStore.getCollection('dialogues');
    if (collection.size <= config.maxTotal) return;

    // 按 userId 分组，每组单独限制
    const byUser = {};
    const noUserDocs = [];
    for (const doc of collection.values()) {
      if (doc.userId) {
        if (!byUser[doc.userId]) byUser[doc.userId] = [];
        byUser[doc.userId].push(doc);
      } else {
        noUserDocs.push(doc);
      }
    }

    let totalDeleted = 0;
    const maxPerUser = Math.max(50, Math.floor(config.maxTotal / Math.max(Object.keys(byUser).length, 1)));

    for (const [userId, userDocs] of Object.entries(byUser)) {
      if (userDocs.length <= maxPerUser) continue;
      userDocs.sort((a, b) => new Date(a[config.sortField] || 0) - new Date(b[config.sortField] || 0));
      const toDelete = userDocs.slice(0, userDocs.length - maxPerUser);
      for (const doc of toDelete) {
        collection.delete(doc._id);
        totalDeleted++;
      }
    }

    // 处理没有 userId 的记录
    if (noUserDocs.length > 50) {
      noUserDocs.sort((a, b) => new Date(a[config.sortField] || 0) - new Date(b[config.sortField] || 0));
      const toDelete = noUserDocs.slice(0, noUserDocs.length - 50);
      for (const doc of toDelete) {
        collection.delete(doc._id);
        totalDeleted++;
      }
    }

    if (totalDeleted > 0) {
      Logger.info(`[DataCleanup] 已清理 ${totalDeleted} 条旧对话历史（按用户隔离），当前保留 ${collection.size} 条`);
      memoryStore.markDirty('dialogues');
    }
  }

  // SETTINGS-P2-2026-0722: _cleanupMemories 已随 memories 全链拆除移除

  /**
   * 清理用户存档 - 按用户限制数量和自动存档数量
   */
  _cleanupUserSaves(memoryStore, config) {
    const collection = memoryStore.getCollection('user_saves');
    const docs = Array.from(collection.values());

    // 按 userId 分组
    const byUser = {};
    for (const doc of docs) {
      const userId = doc.userId || 'anonymous';
      if (!byUser[userId]) byUser[userId] = [];
      byUser[userId].push(doc);
    }

    let totalDeleted = 0;

    for (const [userId, userDocs] of Object.entries(byUser)) {
      // 分离置顶存档（永不删除）
      const pinnedDocs = userDocs.filter(d => d.isPinned);
      const unpinnedDocs = userDocs.filter(d => !d.isPinned);

      // 先清理自动存档（非置顶）
      const autoSaves = unpinnedDocs.filter(d => d.isAutoSave);
      if (autoSaves.length > config.maxAutoSavePerUser) {
        autoSaves.sort((a, b) => new Date(a[config.sortField] || 0) - new Date(b[config.sortField] || 0));
        const toDelete = autoSaves.slice(0, autoSaves.length - config.maxAutoSavePerUser);
        for (const doc of toDelete) {
          collection.delete(doc._id);
          totalDeleted++;
        }
      }

      // 再检查总数量限制（置顶存档不计入）
      const remainingUnpinned = unpinnedDocs.filter(d => collection.has(d._id));
      const maxUnpinned = Math.max(0, config.maxPerUser - pinnedDocs.length);

      if (remainingUnpinned.length > maxUnpinned) {
        // 排序：自动存档优先删除，然后按时间旧的优先
        remainingUnpinned.sort((a, b) => {
          if (a.isAutoSave !== b.isAutoSave) return a.isAutoSave ? -1 : 1;
          return new Date(a[config.sortField] || 0) - new Date(b[config.sortField] || 0);
        });

        const toDelete = remainingUnpinned.slice(0, remainingUnpinned.length - maxUnpinned);
        for (const doc of toDelete) {
          collection.delete(doc._id);
          totalDeleted++;
        }
      }
    }

    if (totalDeleted > 0) {
      Logger.info(`[DataCleanup] 已清理 ${totalDeleted} 个旧存档（置顶存档已保护），当前保留 ${collection.size} 个`);
      memoryStore.markDirty('user_saves');
    }
  }

  /**
   * 手动触发全量清理（可用于定时任务或管理后台）
   */
  cleanupAll(memoryStore) {
    for (const collectionName of Object.keys(CLEANUP_CONFIG)) {
      this.cleanupCollection(collectionName, memoryStore);
    }
  }
}

module.exports = new DataCleanup();
