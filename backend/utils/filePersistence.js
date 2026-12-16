/**
 * 文件持久化 - 为内存存储提供数据持久化
 * v2.0 改进：
 * - 分集合独立存储（避免单文件过大）
 * - 只保存变更的集合（dirty tracking）
 * - 原子写入（临时文件+重命名）
 * - 单文件大小告警
 * - 兼容旧版 memory_store.json 迁移
 */

const fs = require('fs').promises;
const path = require('path');
const Logger = require('./logger');

const DATA_DIR = path.join(__dirname, '..', 'data');
const SINGLE_FILE_SIZE_THRESHOLD = 2 * 1024 * 1024; // 2MB 告警阈值

class FilePersistence {
  constructor() {
    this.autoSaveInterval = null;
    this.isLoading = false;
  }

  // 获取集合文件路径
  _getCollectionFile(name) {
    return path.join(DATA_DIR, `${name}.json`);
  }

  // 确保数据目录存在
  async ensureDataDir() {
    try {
      await fs.mkdir(DATA_DIR, { recursive: true });
    } catch (error) {
      Logger.error('创建数据目录失败:', error.message);
    }
  }

  // 原子写入文件
  async _atomicWrite(filePath, data) {
    const tempFile = `${filePath}.tmp`;
    try {
      await fs.writeFile(tempFile, data, 'utf8');
      await fs.rename(tempFile, filePath);
      return true;
    } catch (error) {
      Logger.error(`[FilePersistence] 原子写入失败: ${filePath}`, error.message);
      // 尝试清理临时文件
      try { await fs.unlink(tempFile); } catch (err) {
        Logger.debug('[FilePersistence] 清理临时文件失败:', tempFile, err.message);
      }
      return false;
    }
  }

  // 检查并告警文件大小
  _checkFileSize(filePath, collectionName) {
    fs.stat(filePath).then(stats => {
      if (stats.size > SINGLE_FILE_SIZE_THRESHOLD) {
        Logger.warn(`[FilePersistence] 集合文件过大: ${collectionName}.json (${(stats.size / 1024 / 1024).toFixed(2)}MB)，建议切换到 MongoDB`);
      }
    }).catch((err) => {
      Logger.debug('[FilePersistence] 检查文件大小失败:', filePath, err.message);
    });
  }

  // 保存指定集合（原子写入）
  async _saveCollection(collectionName, docs) {
    const filePath = this._getCollectionFile(collectionName);
    const data = {
      timestamp: new Date().toISOString(),
      collection: collectionName,
      count: docs.length,
      docs
    };

    const success = await this._atomicWrite(filePath, JSON.stringify(data, null, 2));
    if (success) {
      this._checkFileSize(filePath, collectionName);
    }
    return success;
  }

  // 保存内存数据到文件（只保存 dirty collections）
  async save(memoryStore, specificCollections = null) {
    if (this.isLoading) return;

    try {
      await this.ensureDataDir();

      const collectionsToSave = specificCollections || memoryStore.getDirtyCollections();
      if (collectionsToSave.size === 0) {
        return; // 没有变更，跳过保存
      }

      let savedCount = 0;
      for (const name of collectionsToSave) {
        const collection = memoryStore.collections[name];
        if (!collection) continue;

        const docs = Array.from(collection.values());
        const success = await this._saveCollection(name, docs);
        if (success) savedCount++;
      }

      if (savedCount > 0) {
        Logger.debug(`[FilePersistence] 已保存 ${savedCount} 个集合`);
        memoryStore.clearDirtyCollections();
      }
    } catch (error) {
      Logger.error('[FilePersistence] 保存数据失败:', error.message);
    }
  }

  // 保存所有集合（用于自动保存和进程退出）
  async saveAll(memoryStore) {
    const allNames = new Set(Object.keys(memoryStore.collections));
    return this.save(memoryStore, allNames);
  }

  // 从独立文件加载单个集合
  async _loadCollectionFile(memoryStore, name) {
    const filePath = this._getCollectionFile(name);
    try {
      await fs.access(filePath);
    } catch (err) {
      Logger.debug('[FilePersistence] 集合文件不存在，跳过加载:', filePath, err.message);
      return 0; // 文件不存在，跳过
    }

    try {
      const content = await fs.readFile(filePath, 'utf8');
      const data = JSON.parse(content);

      if (!memoryStore.collections[name]) {
        memoryStore.collections[name] = new Map();
      }
      const collection = memoryStore.collections[name];

      let count = 0;
      if (data.docs && Array.isArray(data.docs)) {
        for (const doc of data.docs) {
          if (doc._id) {
            collection.set(doc._id, doc);
            count++;
          }
        }
      } else if (Array.isArray(data)) {
        // 兼容旧格式（直接是数组）
        for (const doc of data) {
          if (doc._id) {
            collection.set(doc._id, doc);
            count++;
          }
        }
      }

      return count;
    } catch (error) {
      Logger.error(`[FilePersistence] 加载集合失败: ${name}`, error.message);
      return 0;
    }
  }

  // 从文件加载数据到内存
  async load(memoryStore) {
    try {
      await this.ensureDataDir();
      this.isLoading = true;

      // 清空现有数据
      for (const collection of Object.values(memoryStore.collections)) {
        collection.clear();
      }

      let totalCount = 0;

      // 从独立文件加载
      for (const name of Object.keys(memoryStore.collections)) {
        const count = await this._loadCollectionFile(memoryStore, name);
        totalCount += count;
      }

      // 额外加载可能存在的集合（动态集合）
      try {
        const files = await fs.readdir(DATA_DIR);
        const jsonFiles = files.filter(f => f.endsWith('.json') && f !== 'memory_store.json' && f !== 'memory_store.json.backup');
        for (const file of jsonFiles) {
          const name = file.replace('.json', '');
          if (!memoryStore.collections[name]) {
            const count = await this._loadCollectionFile(memoryStore, name);
            totalCount += count;
          }
        }
      } catch (err) {
        Logger.debug('[FilePersistence] 加载动态集合失败:', err.message);
      }

      Logger.info(`[FilePersistence] 已加载 ${totalCount} 条数据`);
      this.isLoading = false;
      return totalCount > 0;
    } catch (error) {
      this.isLoading = false;
      Logger.error('[FilePersistence] 加载数据失败:', error.message);
      return false;
    }
  }

  // 创建每日备份
  async _createDailyBackup() {
    try {
      const now = new Date();
      const dateStr = now.toISOString().split('T')[0].replace(/-/g, '');
      const backupDir = path.join(DATA_DIR, 'backup', dateStr);
      await fs.mkdir(backupDir, { recursive: true });

      const files = await fs.readdir(DATA_DIR);
      const jsonFiles = files.filter(f => f.endsWith('.json') && !f.includes('backup'));

      for (const file of jsonFiles) {
        const src = path.join(DATA_DIR, file);
        const dst = path.join(backupDir, file);
        const content = await fs.readFile(src, 'utf8');
        await fs.writeFile(dst, content, 'utf8');
      }

      Logger.info(`[FilePersistence] 每日备份已创建: ${backupDir} (${jsonFiles.length} 个文件)`);

      // 清理7天前的备份
      const backupRoot = path.join(DATA_DIR, 'backup');
      try {
        const dirs = await fs.readdir(backupRoot);
        const cutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        for (const dir of dirs) {
          // 解析日期目录名 YYYYMMDD
          if (/^\d{8}$/.test(dir)) {
            const year = parseInt(dir.slice(0, 4));
            const month = parseInt(dir.slice(4, 6)) - 1;
            const day = parseInt(dir.slice(6, 8));
            const dirDate = new Date(year, month, day);
            if (dirDate < cutoff) {
              const dirPath = path.join(backupRoot, dir);
              const filesInDir = await fs.readdir(dirPath);
              for (const f of filesInDir) {
                await fs.unlink(path.join(dirPath, f));
              }
              await fs.rmdir(dirPath);
              Logger.info(`[FilePersistence] 已清理过期备份: ${dir}`);
            }
          }
        }
      } catch (e) {
        // 忽略清理错误
      }
    } catch (error) {
      Logger.error('[FilePersistence] 每日备份失败:', error.message);
    }
  }

  // 启动自动保存
  startAutoSave(memoryStore, intervalMinutes = 5) {
    // 先保存一次（全量）
    this.saveAll(memoryStore);

    // 定期保存（只保存 dirty）
    this.autoSaveInterval = setInterval(() => {
      this.save(memoryStore);
    }, intervalMinutes * 60 * 1000);

    Logger.info(`[FilePersistence] 自动保存已启动，每 ${intervalMinutes} 分钟全量保存一次，变更后 100ms 即时保存`);

    // 每日备份（计算到明天凌晨的时间差）
    const now = new Date();
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 2, 0, 0);
    const msUntilBackup = tomorrow.getTime() - now.getTime();
    setTimeout(() => {
      this._createDailyBackup();
      // 之后每24小时备份一次
      setInterval(() => this._createDailyBackup(), 24 * 60 * 60 * 1000);
    }, msUntilBackup);

    // 进程退出时保存
    process.on('SIGINT', async () => {
      Logger.info('[FilePersistence] 正在保存数据...');
      await this.saveAll(memoryStore);
      process.exit(0);
    });

    process.on('SIGTERM', async () => {
      Logger.info('[FilePersistence] 正在保存数据...');
      await this.saveAll(memoryStore);
      process.exit(0);
    });
  }

  // 停止自动保存
  stopAutoSave() {
    if (this.autoSaveInterval) {
      clearInterval(this.autoSaveInterval);
      this.autoSaveInterval = null;
    }
  }
}

// 单例
const filePersistence = new FilePersistence();
module.exports = filePersistence;
