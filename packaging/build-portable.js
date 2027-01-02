/** DIST-4 · Windows便携ZIP组装：生产源码+依赖+Node/Mongo+故事包。 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`${command} 退出码 ${code}`)));
  });
}
function copyTree(src, dest, filter) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true, filter });
}
function copyFile(src, dest) { if (!fs.existsSync(src)) throw new Error(`缺少打包文件: ${src}`); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(src, dest); }
function backendFilter(sourceRoot) {
  return source => {
    const rel = path.relative(sourceRoot, source).replace(/\\/g, '/');
    if (!rel) return true;
    const parts = rel.split('/');
    if (['node_modules', 'logs', '.dbg', 'tests', 'tmp', 'coverage', 'data'].includes(parts[0])) return false;
    if (parts[0].startsWith('backup-')) return false;
    if (parts.some(part => part === '.env' || part.endsWith('.env'))) return false;
    return true;
  };
}
async function buildPortablePackage({ outDir, zip = true } = {}) {
  if (!outDir) throw new Error('buildPortablePackage需要outDir');
  const output = path.resolve(outDir);
  if (fs.existsSync(output)) throw new Error(`输出目录已存在: ${output}`);
  const zipPath = path.resolve(`${output}.zip`);
  try {
    fs.mkdirSync(output, { recursive: true });
    copyTree(path.join(ROOT, 'backend'), path.join(output, 'backend'), backendFilter(path.join(ROOT, 'backend')));
    if (fs.existsSync(path.join(ROOT, 'backend', 'data', 'default-games.json'))) {
      copyFile(path.join(ROOT, 'backend', 'data', 'default-games.json'), path.join(output, 'backend', 'data', 'default-games.json'));
    }
    copyTree(path.join(ROOT, 'public'), path.join(output, 'public'));
    for (const dir of ['js', 'assets', 'images', 'fonts']) {
      if (fs.existsSync(path.join(ROOT, dir))) copyTree(path.join(ROOT, dir), path.join(output, dir));
    }
    for (const file of fs.readdirSync(ROOT)) if (file.endsWith('.css')) copyFile(path.join(ROOT, file), path.join(output, file));
    copyTree(path.join(ROOT, 'packaging', 'lib'), path.join(output, 'packaging', 'lib'));
    copyFile(path.join(ROOT, 'packaging', 'portable', 'start.js'), path.join(output, 'packaging', 'portable', 'start.js'));
    copyFile(path.join(ROOT, 'packaging', 'portable', 'mongo-wrapper.js'), path.join(output, 'packaging', 'portable', 'mongo-wrapper.js'));
    copyFile(path.join(ROOT, 'packaging', 'portable', 'portable.example.json'), path.join(output, 'packaging', 'portable', 'portable.example.json'));
    copyFile(path.join(ROOT, 'packaging', 'resource-replacements.json'), path.join(output, 'packaging', 'resource-replacements.json'));
    // story-health / 完整书本导出所需的故事源 allowlist（原包漏拷 → /api/book/story-health 报 ENOENT，2026-12-22 冒烟抓出）
    copyTree(path.join(ROOT, 'packaging', 'story-sources'), path.join(output, 'packaging', 'story-sources'));
    for (const file of ['start-dahuang.cmd', 'stop-dahuang.cmd']) copyFile(path.join(ROOT, file), path.join(output, file));
    // MIT 与第三方许可声明随副本分发；便携包必须自带 LICENSE、THIRD-PARTY-NOTICES 与 LICENSES
    copyFile(path.join(ROOT, 'LICENSE'), path.join(output, 'LICENSE'));
    for (const file of ['README.md', 'README.en.md', 'AI-CONFIGURATION.md', 'AI-CONFIGURATION.en.md', 'PUBLIC-CONTENT.md', 'PUBLIC-CONTENT.en.md', 'THIRD-PARTY-NOTICES.md', 'RELEASE-NOTES-20261226.md', 'RELEASE-NOTES-20261226.en.md', 'RELEASE-NOTES-20261229.md', 'RELEASE-NOTES-20261229.en.md', 'RELEASE-NOTES-20270102.md', 'RELEASE-NOTES-20270102.en.md']) {
      if (fs.existsSync(path.join(ROOT, file))) copyFile(path.join(ROOT, file), path.join(output, file));
    }
    if (fs.existsSync(path.join(ROOT, 'LICENSES'))) copyTree(path.join(ROOT, 'LICENSES'), path.join(output, 'LICENSES'));
    for (const file of ['说明.txt', '说明.en.txt']) {
      if (fs.existsSync(path.join(ROOT, 'packaging', file))) copyFile(path.join(ROOT, 'packaging', file), path.join(output, 'packaging', file));
    }
    for (const file of ['index.html', 'world-entrance.html', 'settings.html', 'customizable-game.html', 'game-editor.html', 'user-settings.html', 'login.html', 'world-guide.html', 'dialogue-bead-observatory.html', 'map-window.html', 'qianlong-editor.html', 'scene-editor.html', 'experience-editor.html', 'user-character.html', 'world-anchor-editor.html']) {
      if (fs.existsSync(path.join(ROOT, file))) copyFile(path.join(ROOT, file), path.join(output, file));
    }
    const nodeSource = process.env.PORTABLE_NODE_PATH || 'D:\\Program Files\\nodejs\\node.exe';
    copyFile(nodeSource, path.join(output, 'runtime', 'node.exe'));
    const mongodSource = process.env.PORTABLE_MONGOD_PATH || 'C:\\Program Files\\MongoDB\\Server\\8.2\\bin\\mongod.exe';
    copyFile(mongodSource, path.join(output, 'runtime', 'mongodb', 'bin', 'mongod.exe'));
    const config = {
      port: 3100, mongoUri: 'mongodb://127.0.0.1:27017/dhjq_portable', mongoPort: 27017,
      startMongo: true, mongodPath: 'runtime/mongodb/bin/mongod.exe', openBrowser: true, healthTimeoutMs: 120000,
      mongoCacheSizeGB: 1,
      storyPack: 'stories/dahuang-jiuqiu', storyInstall: 'run/story-install.json',
    };
    fs.mkdirSync(path.join(output, 'config'), { recursive: true });
    fs.writeFileSync(path.join(output, 'config', 'portable.json'), JSON.stringify(config, null, 2));
    const npmNode = process.env.PORTABLE_NODE_PATH || 'D:\\Program Files\\nodejs\\node.exe';
    const npmCli = path.join(path.dirname(npmNode), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    await run(npmNode, [npmCli, 'ci', '--omit=dev', '--ignore-scripts'], { cwd: path.join(output, 'backend'), env: process.env });
    require('../backend/node_modules/dotenv').config({ path: path.join(ROOT, 'backend', '.env') });
    const mongoose = require('../backend/node_modules/mongoose');
    const { prepareSource, exportStoryDryRun } = require('./lib/story-pack');
    const source = prepareSource(JSON.parse(fs.readFileSync(path.join(ROOT, 'packaging', 'story-sources', 'dahuang-jiuqiu-v3.json'), 'utf8')), mongoose.Types.ObjectId);
    await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/galgame', { autoIndex: false });
    let storyResult;
    try {
      storyResult = await exportStoryDryRun({ db: mongoose.connection.db, source, outputDir: path.join(output, 'stories', 'dahuang-jiuqiu'), redactSecrets: true });
    } finally { await mongoose.disconnect(); }
    const { localizeStoryResources } = require('./lib/resource-localizer');
    const localized = await localizeStoryResources({ packDir: path.join(output, 'stories', 'dahuang-jiuqiu'), rootDir: output });
    const manifest = {
      format: 'dhjq-portable', schemaVersion: 1, appVersion: require('../backend/package.json').version,
      storyId: source.storyId, storyVersion: source.storyVersion, gameId: source.gameId,
      storyContentHash: localized.contentHash, createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(output, 'package-manifest.json'), JSON.stringify(manifest, null, 2));
    if (zip) {
      const command = `Compress-Archive -Path '${output}\\*' -DestinationPath '${zipPath}' -Force`;
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { stdio: 'ignore' });
    }
    return { outDir: output, zipPath: zip ? zipPath : null, manifest, storyCounts: storyResult.counts };
  } catch (error) {
    fs.rmSync(output, { recursive: true, force: true });
    if (zip && fs.existsSync(zipPath)) fs.rmSync(zipPath, { force: true });
    throw error;
  }
}
if (require.main === module) {
  const i = process.argv.indexOf('--out');
  const outDir = i >= 0 ? process.argv[i + 1] : null;
  buildPortablePackage({ outDir, zip: !process.argv.includes('--no-zip') }).then(result => console.log(JSON.stringify(result, null, 2))).catch(error => { console.error(`[PortableBuild] ${error.message}`); process.exitCode = 1; });
}
module.exports = { buildPortablePackage };
