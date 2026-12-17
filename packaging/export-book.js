/**
 * SETTINGS-BOOKIO S1 · 完整书本导出 CLI（与 settings 按钮同源同服务）
 *
 * 用法：
 *   node packaging/export-book.js --out dist/complete-book.zip
 *   node packaging/export-book.js --help
 *
 * 默认读取 backend/.env 的 MONGODB_URI（主力机生产库，只读），导出完整 story-pack +
 * 本地化 CG/图片并生成 ZIP。不会写游戏库，不会碰玩家存档/AI配置/设置。
 */
const fs = require('fs');
const path = require('path');

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
function printHelp() {
  console.log([
    '大荒九丘 · 完整书本导出 CLI（SETTINGS-BOOKIO S1）',
    '',
    '用法：node packaging/export-book.js --out <输出.zip> [--story-version <版本>]',
    '',
    '说明：',
    '  --out            必填，ZIP 输出路径（建议 dist/complete-book-<日期>.zip）',
    '  --story-version  可选，覆盖 manifest 的 storyVersion；缺省用 source 配置里的版本',
    '  --source         可选，source 配置文件路径（缺省 packaging/story-sources/dahuang-jiuqiu-v3.json）',
    '',
    '行为：只读 MONGODB_URI 指向的生产库；按现有 story-pack 字段投影导出 9 个世界作者集合 + 模板叙事，',
    '      并把 CG/图片本地化进包内 assets/story（D5 资源本地化）。临时目录结束后自动清理。',
    '      该命令不会写游戏库、不会改玩家存档/AI配置/设置。导出后可在 settings 页面/后续导入链使用同一包。',
    '',
    '示例：node packaging/export-book.js --out dist/complete-book.zip',
  ].join('\n'));
}
if (process.argv.includes('--help') || process.argv.includes('-h')) { printHelp(); process.exit(0); }

const outArg = arg('--out');
if (!outArg) { printHelp(); process.exit(2); }
const outAbs = path.resolve(process.cwd(), outArg);
if (path.extname(outAbs).toLowerCase() !== '.zip') { console.error('--out 必须是 .zip 文件'); process.exit(2); }
const storyVersion = arg('--story-version');
if (storyVersion && !/^[0-9A-Za-z._+-]{1,80}$/.test(storyVersion)) { console.error('故事版本格式非法'); process.exit(2); }
const sourcePath = arg('--source') ? path.resolve(process.cwd(), arg('--source')) : undefined;

// 仅在真正执行导出时加载 Mongo/打包核心；--help 不触发服务配置日志。
const mongoose = require('../backend/node_modules/mongoose');
const dotenv = require('../backend/node_modules/dotenv');
dotenv.config({ path: path.join(__dirname, '..', 'backend', '.env') });
const { createCompleteBookArchive, cleanupCompleteBookArchive, ROOT } = require('./lib/book-export');

async function main() {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/galgame', { autoIndex: false, serverSelectionTimeoutMS: 5000 });
  let result = null;
  try {
    result = await createCompleteBookArchive({
      db: mongoose.connection.db, ObjectId: mongoose.Types.ObjectId, sourcePath, storyVersion, rootDir: ROOT,
    });
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.copyFileSync(result.zipPath, outAbs);
    console.log(JSON.stringify({
      out: outAbs, storyId: result.manifest.storyId, storyVersion: result.manifest.storyVersion,
      counts: result.counts, resources: result.resources ? result.resources.count : 0,
      contentHash: result.manifest.contentHash, zipBytes: fs.statSync(outAbs).size,
    }, null, 2));
  } finally {
    if (result) cleanupCompleteBookArchive(result);
    await mongoose.disconnect();
  }
}
main().catch((error) => { console.error(`[完整书本导出] ${error && error.message ? error.message : error}`); process.exitCode = 1; });
