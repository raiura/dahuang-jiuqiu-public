/**
 * SETTINGS-BOOKIO S1 · 完整书本导出（共享核心）
 *
 * 复用 DIST-1 的 story-pack 字段投影/manifest/hash 与 DIST-5 的资源本地化：
 *   1) exportStoryDryRun 只读作者库 → 临时目录生成 dhjq-story-pack
 *   2) localizeStoryResources 把 CG/图片下载/缓存到同一包的 assets/story，并重写 URL
 *   3) 把最终包压缩为 ZIP，交给管理员下载；调用方负责 cleanupCompleteBookArchive
 *
 * 本模块只操作临时目录；不写游戏库、不碰玩家存档/AI配置/设置。
 * 不另造书契：导出的 manifest 与便携版 story-pack 同形。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { prepareSource, exportStoryDryRun } = require('./story-pack');
const { localizeStoryResources } = require('./resource-localizer');

const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_SOURCE_PATH = path.join(ROOT, 'packaging', 'story-sources', 'dahuang-jiuqiu-v3.json');
const DEFAULT_REPLACEMENTS_PATH = path.join(ROOT, 'packaging', 'resource-replacements.json');

function loadStorySource({ sourcePath = DEFAULT_SOURCE_PATH, storyVersion = null, ObjectId = null } = {}) {
  const raw = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
  if (storyVersion != null) raw.storyVersion = storyVersion;
  return prepareSource(raw, ObjectId);
}

function loadResourceReplacements(replacementsPath = DEFAULT_REPLACEMENTS_PATH) {
  try {
    const raw = JSON.parse(fs.readFileSync(replacementsPath, 'utf8'));
    return raw && raw.replacements && typeof raw.replacements === 'object' ? raw.replacements : {};
  } catch (_) {
    return {};
  }
}

function escapePowerShellSingleQuoted(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

function sha256Buffer(buffer) { return crypto.createHash('sha256').update(buffer).digest('hex'); }

/**
 * S1 完整性闸：资源本地化后逐条核 localPath 不越界、存在、bytes/sha256 与 resources.json 相同。
 * 缺一/被改都整包失败；不使用同名覆盖留下的未知文件替代。
 */
function verifyLocalizedResources(packDir, resources) {
  if (!Array.isArray(resources)) throw new Error('资源清单缺少 resources 数组');
  const base = path.resolve(packDir);
  const seenPaths = new Set();
  let totalBytes = 0;
  for (const item of resources) {
    if (!item || typeof item.localPath !== 'string') throw new Error('资源清单条目缺少 localPath');
    const absolute = path.resolve(base, item.localPath);
    if (!absolute.startsWith(base + path.sep)) throw new Error(`资源路径越界: ${item.localPath}`);
    if (seenPaths.has(item.localPath)) throw new Error(`资源 localPath 重复: ${item.localPath}`);
    seenPaths.add(item.localPath);
    let buffer;
    try { buffer = fs.readFileSync(absolute); } catch (_) { throw new Error(`资源文件缺失: ${item.localPath}`); }
    if (buffer.length !== Number(item.bytes)) throw new Error(`资源 bytes 不符: ${item.localPath}`);
    if (sha256Buffer(buffer) !== item.sha256) throw new Error(`资源 sha256 不符: ${item.localPath}`);
    totalBytes += buffer.length;
  }
  return totalBytes;
}

/**
 * Windows 便携/主站都用 PowerShell 自带 Compress-Archive，避免新增 ZIP 依赖。
 * 与 build-portable 的打包方式一致（文件内容全部来自已完成的书包临时目录）。
 */
function zipDirectoryWindows(packDir, zipPath) {
  return new Promise((resolve, reject) => {
    const command = `Compress-Archive -Path ${escapePowerShellSingleQuoted(path.join(packDir, '*'))} -DestinationPath ${escapePowerShellSingleQuoted(zipPath)} -Force`;
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true }, (error) => {
      if (error) reject(new Error(`完整书本 ZIP 打包失败: ${error.message}`));
      else resolve();
    });
  });
}

/**
 * 导出一本完整书到临时目录并（默认）压缩 ZIP。
 * @param {Object} opts
 * @param {Object} opts.db Mongo Db（由调用方连接；本函数只读）
 * @param {Object} [opts.source] 已 prepareSource 的 source；缺省从 sourcePath 读取当前主书 source
 * @param {string} [opts.sourcePath]
 * @param {*} [opts.ObjectId] mongoose.Types.ObjectId，用于把 source 的 worldbook ids 转 ObjectId
 * @param {string|null} [opts.storyVersion] 覆盖 source.storyVersion；不传沿用 source 文件
 * @param {string} [opts.rootDir] 仓库根目录（取 resource-replacements）
 * @param {Object|null} [opts.replacements] 资源 URL 替换表；null=读 resource-replacements.json；{} = 不替换
 * @param {boolean} [opts.localize=true] 是否做 CG/图片本地化；S1 默认必须true
 * @param {boolean} [opts.redactSecrets=true] 复用 story-pack 的精确敏感键脱敏
 * @param {string} [opts.workRoot=os.tmpdir()] 临时目录根（测试可指定）
 * @param {Function} [opts.zipDirectory] 测试可注入；缺省 PowerShell Compress-Archive
 */
async function createCompleteBookArchive(opts = {}) {
  const {
    db, sourcePath = DEFAULT_SOURCE_PATH, source: providedSource = null, ObjectId = null,
    storyVersion = null, rootDir = ROOT, replacements = null, localize = true,
    redactSecrets = true, workRoot = os.tmpdir(), zipDirectory = zipDirectoryWindows,
    now = new Date(),
  } = opts;
  if (!db || typeof db.collection !== 'function') throw new Error('完整书本导出需要 Mongo db');

  const source = providedSource
    ? (storyVersion != null ? { ...providedSource, storyVersion } : providedSource)
    : loadStorySource({ sourcePath, storyVersion, ObjectId });
  if (!source || !source.storyId || !source.storyVersion || !source.gameId) {
    throw new Error('完整书本 source 缺少 storyId/storyVersion/gameId');
  }

  const tempRoot = fs.mkdtempSync(path.join(workRoot, 'dhjq-book-export-'));
  const packDir = path.join(tempRoot, String(source.storyId));
  const zipPath = path.join(tempRoot, `${source.storyId}-${source.storyVersion}.zip`);

  try {
    const exported = await exportStoryDryRun({ db, source, now, redactSecrets, outputDir: packDir });
    let resourceInfo = null;
    if (localize) {
      const replacementMap = replacements === null ? loadResourceReplacements(path.join(rootDir, 'packaging', 'resource-replacements.json')) : replacements;
      resourceInfo = await localizeStoryResources({ packDir, rootDir: packDir, replacements: replacementMap });
    }
    // localizeStoryResources 会独立读/写 manifest.json，exported.manifest 是旧对象；收口必须重读最终 manifest。
    const manifest = JSON.parse(fs.readFileSync(path.join(packDir, 'manifest.json'), 'utf8'));
    if (resourceInfo && manifest.resources && manifest.resources.path) {
      // 完整书边界补强：resource-localizer 只写 count/path；S1 把 resources.json 自身与资源总量钉进 manifest。
      // 不改 D5 localizer，不影响 D2 assertManifest（它只检查 files[10]）；S2 应将此处当作资源完整性入口。
      const resourcesJson = fs.readFileSync(path.join(packDir, manifest.resources.path));
      const resourceManifest = JSON.parse(resourcesJson.toString('utf8'));
      if (!resourceManifest || resourceManifest.resources.length !== manifest.resources.count) {
        throw new Error('resources.json 条数与 manifest.resources.count 不符');
      }
      const verifiedBytes = verifyLocalizedResources(packDir, resourceManifest.resources);
      manifest.resources.bytes = resourcesJson.length;
      manifest.resources.sha256 = crypto.createHash('sha256').update(resourcesJson).digest('hex');
      manifest.resources.totalBytes = verifiedBytes;
      fs.writeFileSync(path.join(packDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    }
    await zipDirectory(packDir, zipPath);
    return {
      tempRoot, packDir, zipPath, manifest,
      counts: exported.counts, totalBytes: exported.totalBytes,
      resources: resourceInfo ? { count: resourceInfo.count, contentHash: resourceInfo.contentHash } : null,
      exported,
    };
  } catch (error) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    throw error;
  }
}

function cleanupCompleteBookArchive(result) {
  if (result && result.tempRoot) {
    fs.rmSync(result.tempRoot, { recursive: true, force: true });
  }
}

module.exports = {
  ROOT, DEFAULT_SOURCE_PATH, DEFAULT_REPLACEMENTS_PATH,
  loadStorySource, loadResourceReplacements,
  zipDirectoryWindows, verifyLocalizedResources, createCompleteBookArchive, cleanupCompleteBookArchive,
};
